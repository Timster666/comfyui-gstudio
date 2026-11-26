"""gstudio: a simple prompt builder for MiniMax H3 videos, at /comfyui-gstudio.

It renders through MiniMax H3 Vision (comfyui-minimax-h3-vision), which must be installed in the same ComfyUI, and
adds no nodes of its own. Relative imports only: ComfyUI loads custom node packs as packages.
"""

from . import gstudio_server

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
WEB_DIRECTORY = "./web"

gstudio_server.install()

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
