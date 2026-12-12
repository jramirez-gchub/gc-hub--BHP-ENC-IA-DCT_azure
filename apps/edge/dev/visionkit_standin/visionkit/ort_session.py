"""onnxruntime session helper camera-lab calls to check the GPU. The stand-in opens nothing."""


def open_session(path, providers=None):
    raise RuntimeError("visionkit stand-in: no onnxruntime session")
