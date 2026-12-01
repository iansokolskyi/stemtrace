"""Full-featured FastAPI extension with embedded consumer."""

from __future__ import annotations

from contextlib import AbstractAsyncContextManager, asynccontextmanager
from typing import TYPE_CHECKING, Any, overload

# Runtime import: FastAPI resolves endpoint annotations when registering routes.
from fastapi import Request  # noqa: TC002
from fastapi.responses import RedirectResponse

from stemtrace.server.anomaly_settings import anomaly_settings
from stemtrace.server.consumer import AsyncEventConsumer
from stemtrace.server.fastapi.api_key import normalize_api_key
from stemtrace.server.fastapi.login_throttle import LoginThrottle
from stemtrace.server.fastapi.paths import browser_path
from stemtrace.server.fastapi.router import create_router
from stemtrace.server.groups import build_group_config
from stemtrace.server.inspect_probe import InspectProbe
from stemtrace.server.store import GraphStore, WorkerRegistry, WorkerTimeline
from stemtrace.server.ui.static import get_static_router
from stemtrace.server.websocket import WebSocketManager

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Callable, Mapping
    from datetime import timedelta

    from fastapi import APIRouter, FastAPI

    from stemtrace.core.groups import GroupConfig
    from stemtrace.server.fastapi.form_auth import FormAuthConfig
    from stemtrace.server.groups import GroupsInput

    LifespanNone = Callable[[Any], AbstractAsyncContextManager[None, bool | None]]
    LifespanState = Callable[
        [Any],
        AbstractAsyncContextManager[Mapping[str, Any], bool | None],
    ]
    Lifespan = LifespanNone | LifespanState


@asynccontextmanager
async def _null_lifespan(app: Any) -> AsyncIterator[None]:  # noqa: ARG001
    yield


class StemtraceExtension:
    """Complete FastAPI integration: store, consumer, WebSocket, and router.

    Examples:
        Recommended::

            app = FastAPI(lifespan=my_lifespan)
            stemtrace = StemtraceExtension(broker_url="redis://localhost:6379")
            stemtrace.init_app(app)  # Wraps lifespan + adds router

        RabbitMQ broker, Redis event transport (replay across restarts)::

            stemtrace = StemtraceExtension(
                broker_url="amqp://guest:guest@localhost:5672//",
                transport_url="redis://localhost:6379/0",
            )
            stemtrace.init_app(app)

        Manual::

            stemtrace = StemtraceExtension(broker_url="redis://localhost:6379")
            app = FastAPI(lifespan=stemtrace.lifespan)
            app.include_router(stemtrace.router, prefix="/stemtrace")
    """

    def __init__(
        self,
        broker_url: str,
        *,
        transport_url: str | None = None,
        embedded_consumer: bool = True,
        serve_ui: bool = True,
        prefix: str = "/stemtrace",
        ttl: int = 86400,
        max_nodes: int = 10000,
        auth_dependency: Any = None,
        form_auth_config: FormAuthConfig | None = None,
        node_alias_from_arguments: str | None = None,
        groups: GroupsInput = None,
        api_key: str | None = None,
        anomaly_stuck_factor: float | str | None = None,
        anomaly_stuck_floor: timedelta | str | None = None,
        anomaly_stuck_ceiling: timedelta | str | None = None,
        anomaly_stuck_min_samples: int | str | None = None,
        anomaly_pending_grace: timedelta | str | None = None,
        anomaly_registry_window: timedelta | str | None = None,
    ) -> None:
        """Initialize extension with broker and transport configuration.

        Args:
            broker_url: Celery broker URL used for on-demand inspection (workers/registry).
            transport_url: Event transport URL used to consume stemtrace events. If None,
                defaults to broker_url.
            embedded_consumer: Whether to start the event consumer inside the FastAPI process.
            serve_ui: Whether to serve the bundled React UI.
            prefix: Mount path for stemtrace routes (also used as event prefix after normalization).
            ttl: Event retention window in seconds (transport-specific).
            max_nodes: Maximum number of nodes to keep in memory.
            auth_dependency: Optional FastAPI dependency applied to all routes for authentication.
            form_auth_config: Optional cookie-session configuration used to protect WebSocket.
            node_alias_from_arguments: Key to derive graph node display name from task
                arguments. Digit string for args[index], string for kwargs[key].
            groups: Code-defined task groups: a list of ``GroupRule`` (or dicts
                with the same fields) or a path to a TOML file. First match wins;
                other tasks get their automatic group. None for automatic only.
                Unlike ``init_app()``, doesn't read ``STEMTRACE_GROUPS``.
            api_key: Require ``Authorization: Bearer <key>`` on the JSON API
                (not the liveness probe) and the WebSocket. With form login, a
                valid session cookie also passes; with ``auth_dependency``, the
                key or the dependency lets a JSON API request in (the WebSocket,
                which the dependency doesn't cover, needs the key). At least 16
                visible ASCII characters. Unlike
                ``init_app()``, doesn't read ``STEMTRACE_API_KEY``.
            anomaly_stuck_factor: A running task is stuck after this many times
                its name's p95 runtime (default 3, at most 100000).
            anomaly_stuck_floor: Never stuck sooner than this (default 10 minutes).
            anomaly_stuck_ceiling: Stuck after this long when the name has too few
                runs to have a p95 (default 1 hour).
            anomaly_stuck_min_samples: Completed runs a name needs before its p95
                counts (default 5).
            anomaly_pending_grace: How long a task may wait for a worker that
                knows its name before it counts as unregistered (default 5
                minutes).
            anomaly_registry_window: How recent the last inspect reply must be
                for task names to be trusted (default 10 minutes). The durations
                are a ``timedelta`` or a string like ``90s``, ``10m`` or ``1h``.
                Unlike ``init_app()``, the ``anomaly_*`` settings don't read
                their ``STEMTRACE_ANOMALY_*`` env vars.

        Raises:
            ConfigurationError: If ``groups`` is invalid or its file can't be
                loaded, ``api_key`` is too short or has invalid characters, or an
                ``anomaly_*`` value isn't positive (the factor also
                at most 100000).
                A bad ``auth_dependency`` doesn't raise here, but in ``router``.
        """
        self._broker_url = broker_url
        self._transport_url = transport_url or broker_url
        self._serve_ui = serve_ui
        self._prefix = self._normalize_prefix(prefix)
        self._auth_dependency = auth_dependency
        self._form_auth_config = form_auth_config

        self._anomaly_settings = anomaly_settings(
            stuck_factor=anomaly_stuck_factor,
            stuck_floor=anomaly_stuck_floor,
            stuck_ceiling=anomaly_stuck_ceiling,
            stuck_min_samples=anomaly_stuck_min_samples,
            pending_grace=anomaly_pending_grace,
            authority_window=anomaly_registry_window,
        )
        self._store = GraphStore(max_nodes=max_nodes)
        self._worker_registry = WorkerRegistry()
        self._worker_timeline = WorkerTimeline()
        self._inspect_probe = InspectProbe()
        self._ws_manager = WebSocketManager()
        self._consumer: AsyncEventConsumer | None = None

        if embedded_consumer:
            self._consumer = AsyncEventConsumer(
                self._transport_url,
                self._store,
                prefix=self._prefix,
                ttl=ttl,
                worker_registry=self._worker_registry,
                worker_timeline=self._worker_timeline,
            )

        self._node_alias_from_arguments = node_alias_from_arguments
        self._groups = build_group_config(groups)
        self._api_key = normalize_api_key(api_key)
        # Counts failed key attempts per IP; init_app and the CLI hand it to
        # the login router too, so both count against the same IP limit.
        self._auth_throttle = LoginThrottle() if self._api_key else None

        self._store.add_listener(self._ws_manager.queue_event)

    @staticmethod
    def _normalize_prefix(prefix: str) -> str:
        """Normalize a mount/stream prefix by stripping leading/trailing slashes."""
        return prefix.strip("/")

    @property
    def groups(self) -> GroupConfig:
        """The validated task group rules."""
        return self._groups

    @property
    def auth_throttle(self) -> LoginThrottle | None:
        """Failed-attempt throttle for the API key, or None without a key."""
        return self._auth_throttle

    @property
    def store(self) -> GraphStore:
        """The in-memory graph store."""
        return self._store

    @property
    def consumer(self) -> AsyncEventConsumer | None:
        """Event consumer, or None if embedded_consumer=False."""
        return self._consumer

    @property
    def ws_manager(self) -> WebSocketManager:
        """The WebSocket connection manager."""
        return self._ws_manager

    @property
    def worker_registry(self) -> WorkerRegistry:
        """The worker registry for lifecycle tracking."""
        return self._worker_registry

    @property
    def worker_timeline(self) -> WorkerTimeline:
        """The worker event history that tells an interrupted task from a running one."""
        return self._worker_timeline

    @property
    def router(self) -> APIRouter:
        """Pre-configured router. Mount with app.include_router().

        Raises:
            ConfigurationError: If ``auth_dependency`` isn't a ``Depends(...)``
                or ``Security(...)`` that wraps a callable. ``StemtraceExtension(...)``
                itself doesn't raise for it; this does.
        """
        router = create_router(
            store=self._store,
            consumer=self._consumer,
            ws_manager=self._ws_manager,
            worker_registry=self._worker_registry,
            broker_url=self._broker_url,
            auth_dependency=self._auth_dependency,
            form_auth_config=self._form_auth_config,
            node_alias_from_arguments=self._node_alias_from_arguments,
            groups=self._groups,
            api_key=self._api_key,
            auth_throttle=self._auth_throttle,
            worker_timeline=self._worker_timeline,
            anomaly_settings=self._anomaly_settings,
            inspect_probe=self._inspect_probe,
        )

        if self._serve_ui:
            ui_router = get_static_router(
                show_logout=self._form_auth_config is not None
            )
            if ui_router is not None:
                router.include_router(ui_router)

        return router

    def init_app(self, app: FastAPI, *, prefix: str | None = None) -> None:
        """Initialize stemtrace on a FastAPI app. Wraps lifespan and adds router.

        Raises:
            ConfigurationError: As ``router``; the app is then left unchanged.
        """
        mount_prefix = f"/{self._normalize_prefix(prefix or self._prefix)}"
        router = self.router  # built first: a refusal must not touch the app

        original_lifespan = app.router.lifespan_context
        app.router.lifespan_context = self._wrap_lifespan(original_lifespan)

        # Add redirect for no-trailing-slash (prevents fall-through to catch-all mounts)
        @app.get(mount_prefix, include_in_schema=False)
        async def _stemtrace_redirect(request: Request) -> RedirectResponse:
            return RedirectResponse(
                url=browser_path(request.scope, f"{mount_prefix}/"), status_code=307
            )

        app.include_router(router, prefix=mount_prefix)

    @overload
    def _wrap_lifespan(self, original: LifespanNone) -> LifespanNone: ...

    @overload
    def _wrap_lifespan(self, original: LifespanState) -> LifespanState: ...

    def _wrap_lifespan(self, original: Any) -> Any:
        """Wrap a lifespan with stemtrace startup/shutdown."""

        @asynccontextmanager
        async def _wrapped(app: Any) -> AsyncIterator[Any]:
            # The first lifespan owns the loop, consumer and probe; a nested one only
            # logs (start_broadcast_loop warns) and must not restart or stop them.
            owner = not self._ws_manager.is_broadcasting
            await self._ws_manager.start_broadcast_loop()
            if owner:
                try:
                    if self._consumer is not None:
                        self._consumer.start()
                    self._inspect_probe.start()
                except BaseException:
                    # A failed startup must not leave a dead loop that later lifespans keep
                    self._inspect_probe.stop()
                    if self._consumer is not None:
                        self._consumer.stop()
                    await self._ws_manager.stop_broadcast_loop()
                    raise
            try:
                async with original(app) as state:
                    yield state
            finally:
                if owner:
                    self._inspect_probe.stop()
                    if self._consumer is not None:
                        self._consumer.stop()
                    await self._ws_manager.stop_broadcast_loop()

        return _wrapped

    @property
    def lifespan(self) -> LifespanNone:
        """Standalone lifespan for manual setup (use init_app instead)."""
        return self._wrap_lifespan(_null_lifespan)

    def compose_lifespan(self, other_lifespan: Lifespan) -> Lifespan:
        """Compose stemtrace lifespan with another lifespan (for manual setup)."""
        return self._wrap_lifespan(other_lifespan)
