"""Edge input API (draft v1): a local HTTP+JSON API where an external perception process pushes its data.

`openapi.json` is the single source of truth: the server validates every request body with its `components.schemas`.
`server.py` is the HTTP side (routing, authentication, limits), `schema.py` the validators, `mapping.py` the map to
the edge contract and `movement.py` the movement aggregator. The source `api` (`sources/api.py`) holds the state.
"""

from .schema import API_VERSION, Issue
from .server import ApiError, ApiServer, Backend

__all__ = ["API_VERSION", "ApiError", "ApiServer", "Backend", "Issue"]
