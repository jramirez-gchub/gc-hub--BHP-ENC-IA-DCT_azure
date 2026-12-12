"""Errors camera-lab catches."""


class EvaluationLimitReached(Exception):  # noqa: N818 - the name camera-lab catches
    """The real SDK raises it past the evaluation limit. The stand-in never raises it."""
