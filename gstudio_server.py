"""gstudio's page (/comfyui-gstudio) and its own small API (/gstudio/api/...).

Rendering goes through MiniMax H3 Vision's routes (/mmflow/api/..., see API.md in comfyui-minimax-h3-vision), called
from the page. This file only keeps what is gstudio's own: the prompt library, the subjects and their pictures,
in ComfyUI's user folder (user/gstudio) and in Google Drive (drive.py).
"""

import asyncio
import json
import logging
import os
import re
import time
import uuid

from aiohttp import web

from . import drive

LOG = logging.getLogger("gstudio")
HERE = os.path.dirname(os.path.abspath(__file__))
APP_DIR = os.path.join(HERE, "app")
DEFAULTS = os.path.join(HERE, "defaults.json")

PICTURE_TYPES = {".png", ".jpg", ".jpeg", ".webp"}
GENDERS = ("woman", "man", "person")
FILE_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}\.(png|jpg|jpeg|webp)$")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
LIMITS = {"categories": 100, "choices": 200, "parts": 10, "name": 80, "part": 2000, "subjects": 200, "pictures": 9}

_lock = asyncio.Lock()


# ---------------------------------------------------------------- storage

def data_dir(*parts):
    import folder_paths
    path = os.path.join(folder_paths.get_user_directory(), "gstudio", *parts)
    os.makedirs(path if not os.path.splitext(path)[1] else os.path.dirname(path), exist_ok=True)
    return path


def read_json(name, fallback):
    try:
        with open(data_dir(name), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return fallback() if callable(fallback) else fallback


def write_json(name, data, sync=True):
    path = data_dir(name)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)
    if sync:
        drive.SYNC.changed()


def new_id(prefix):
    return prefix + uuid.uuid4().hex[:10]


def defaults():
    with open(DEFAULTS, encoding="utf-8") as f:
        return clean_library(json.load(f))


def text(value, limit):
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def clean_library(lib):
    """The library with only what belongs in it, or ValueError."""
    if not isinstance(lib, dict) or not isinstance(lib.get("categories"), list):
        raise ValueError("That isn't a gstudio prompt library.")
    cats, seen = [], set()
    for c in lib["categories"][:LIMITS["categories"]]:
        if not isinstance(c, dict):
            continue
        cid = c.get("id") if isinstance(c.get("id"), str) and ID_RE.match(c["id"]) and c["id"] not in seen else new_id("k")
        seen.add(cid)
        choices = []
        for ch in (c.get("choices") or [])[:LIMITS["choices"]]:
            if not isinstance(ch, dict):
                continue
            chid = ch.get("id") if isinstance(ch.get("id"), str) and ID_RE.match(ch["id"]) and ch["id"] not in seen else new_id("c")
            seen.add(chid)
            parts = [str(p).strip()[:LIMITS["part"]] for p in (ch.get("parts") or []) if str(p or "").strip()]
            choices.append({"id": chid, "name": text(ch.get("name"), LIMITS["name"]) or "Untitled",
                            "parts": parts[:LIMITS["parts"]]})
        cats.append({"id": cid, "name": text(c.get("name"), LIMITS["name"]) or "Untitled",
                     "multi": bool(c.get("multi")), "choices": choices})
    return {"version": 1, "saved": time.time(), "categories": cats}


def read_library():
    """The library here, or the built-in one when there is none yet (not written until the first change, so it
    never wins over the Drive copy)."""
    lib = read_json("library.json", None)
    try:
        return clean_library(lib) if lib else defaults()
    except ValueError:
        return defaults()


def read_subjects():
    data = read_json("subjects.json", {"version": 1, "subjects": []})
    if not isinstance(data, dict) or not isinstance(data.get("subjects"), list):
        data = {"version": 1, "subjects": []}
    folder = data_dir("subjects")
    for s in data["subjects"]:
        s["images"] = [f for f in s.get("images", []) if isinstance(f, str) and FILE_RE.match(f)
                       and os.path.exists(os.path.join(folder, f))]
    return data


def unused_pictures():
    """Pictures in the subjects folder that no subject has (one deleted, or brought back from Drive): removed, so the
    mirror on Drive moves them to its trash."""
    used = {f for s in read_subjects()["subjects"] for f in s["images"]}
    folder = data_dir("subjects")
    for f in os.listdir(folder):
        if FILE_RE.match(f) and f not in used:
            try:
                os.remove(os.path.join(folder, f))
            except OSError:
                pass


def subject_view(s):
    return {"id": s["id"], "name": s["name"], "gender": s["gender"], "images": s["images"]}


async def save_pictures(request_or_parts, subject_id):
    """The pictures of a multipart body, saved to the subjects folder. Returns (fields, files)."""
    reader = await request_or_parts.multipart()
    fields, files = {}, []
    folder = data_dir("subjects")
    while True:
        part = await reader.next()
        if part is None:
            break
        if part.name == "file" and part.filename:
            ext = os.path.splitext(part.filename)[1].lower()
            if ext not in PICTURE_TYPES:
                raise web.HTTPBadRequest(text="%s isn't a picture gstudio takes (PNG, JPEG or WebP)." % part.filename)
            name = "%s_%s%s" % (subject_id, uuid.uuid4().hex[:8], ".jpg" if ext == ".jpeg" else ext)
            with open(os.path.join(folder, name), "wb") as f:
                while True:
                    chunk = await part.read_chunk(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
            files.append(name)
        elif part.name:
            fields[part.name] = (await part.text())[:200]
    return fields, files


def find(data, sid):
    for s in data["subjects"]:
        if s["id"] == sid:
            return s
    raise web.HTTPNotFound(text="That subject isn't there any more.")


# ---------------------------------------------------------------- routes

async def page(request):
    with open(os.path.join(APP_DIR, "index.html"), encoding="utf-8") as f:
        html = f.read()
    stamp = str(int(max(os.path.getmtime(os.path.join(APP_DIR, n)) for n in os.listdir(APP_DIR))))
    return web.Response(text=html.replace("__V__", stamp), content_type="text/html",
                        headers={"Cache-Control": "no-store"})


async def page_slash(request):
    raise web.HTTPFound("/comfyui-gstudio")


async def get_all(request):
    """Everything the page starts with: the library, the subjects, which Vision reference each picture is on this
    pod, and Drive's state. Waits for Drive's copy the first time."""
    await drive.SYNC.ready()
    if not os.path.exists(data_dir("library.json")) and (drive.SYNC.pulled or not drive.SYNC.usable()):
        # First start, and Drive had no library either (its copy is in, so nothing there is overwritten): save
        # the starter library, so the gstudio folder shows up in Drive straight away.
        async with _lock:
            if not os.path.exists(data_dir("library.json")):
                write_json("library.json", defaults())
    return web.json_response({"library": read_library(), "subjects": read_subjects()["subjects"],
                              "refs": read_json("refs.json", {}), "drive": drive.SYNC.view(),
                              "defaults": defaults()})


async def put_library(request):
    body = await request.json()
    try:
        lib = clean_library(body.get("library"))
    except ValueError as error:
        raise web.HTTPBadRequest(text=str(error))
    async with _lock:
        write_json("library.json", lib)
    return web.json_response({"library": lib, "drive": drive.SYNC.view()})


async def add_subject(request):
    sid = new_id("s")
    fields, files = await save_pictures(request, sid)
    async with _lock:
        data = read_subjects()
        if len(data["subjects"]) >= LIMITS["subjects"]:
            raise web.HTTPBadRequest(text="That's as many subjects as gstudio keeps.")
        s = {"id": sid, "name": text(fields.get("name"), 40) or "Subject", "added": time.time(),
             "gender": fields.get("gender") if fields.get("gender") in GENDERS else "person",
             "images": files[:LIMITS["pictures"]]}
        data["subjects"].append(s)
        write_json("subjects.json", data)
    return web.json_response({"subject": subject_view(s), "drive": drive.SYNC.view()})


async def update_subject(request):
    """PATCH {name?, gender?, images?}: images is the pictures to keep, in order (one left out is removed)."""
    body = await request.json()
    async with _lock:
        data = read_subjects()
        s = find(data, request.match_info["id"])
        if "name" in body:
            s["name"] = text(body["name"], 40) or s["name"]
        if body.get("gender") in GENDERS:
            s["gender"] = body["gender"]
        if isinstance(body.get("images"), list):
            keep = [f for f in body["images"] if f in s["images"]]
            for f in set(s["images"]) - set(keep):
                try:
                    os.remove(data_dir("subjects", f))
                except OSError:
                    pass
            s["images"] = keep
        write_json("subjects.json", data)
    return web.json_response({"subject": subject_view(s), "drive": drive.SYNC.view()})


async def add_pictures(request):
    sid = request.match_info["id"]
    async with _lock:
        find(read_subjects(), sid)
    _, files = await save_pictures(request, sid)
    async with _lock:
        data = read_subjects()
        s = find(data, sid)
        room = LIMITS["pictures"] - len(s["images"])
        for f in files[max(room, 0):]:
            os.remove(data_dir("subjects", f))
        s["images"] += files[:max(room, 0)]
        write_json("subjects.json", data)
    if room < len(files):
        raise web.HTTPBadRequest(text="A subject has at most %d pictures (H3 takes 9 in one video)." % LIMITS["pictures"])
    return web.json_response({"subject": subject_view(s), "drive": drive.SYNC.view()})


async def delete_subject(request):
    async with _lock:
        data = read_subjects()
        s = find(data, request.match_info["id"])
        data["subjects"].remove(s)
        for f in s["images"]:
            try:
                os.remove(data_dir("subjects", f))
            except OSError:
                pass
        write_json("subjects.json", data)
    return web.json_response({"ok": True, "drive": drive.SYNC.view()})


async def order_subjects(request):
    ids = (await request.json()).get("ids") or []
    async with _lock:
        data = read_subjects()
        place = {sid: i for i, sid in enumerate(ids)}
        data["subjects"].sort(key=lambda s: place.get(s["id"], len(place)))
        write_json("subjects.json", data)
    return web.json_response({"ok": True, "drive": drive.SYNC.view()})


async def picture(request):
    name = request.match_info["file"]
    if not FILE_RE.match(name):
        raise web.HTTPNotFound()
    path = data_dir("subjects", name)
    if not os.path.exists(path):
        raise web.HTTPNotFound()
    return web.FileResponse(path, headers={"Cache-Control": "max-age=31536000, immutable"})


async def put_refs(request):
    """PUT {file: vision reference id}: where each subject picture is in Vision's references on this pod."""
    body = await request.json()
    async with _lock:
        refs = read_json("refs.json", {})
        for f, rid in (body or {}).items():
            if FILE_RE.match(str(f)) and isinstance(rid, str) and ID_RE.match(rid):
                refs[f] = rid
        write_json("refs.json", refs, sync=False)
    return web.json_response({"refs": refs})


async def get_drive(request):
    return web.json_response(drive.SYNC.view())


async def sync_drive(request):
    if drive.problem() == "off":
        raise web.HTTPBadRequest(text="Google Drive isn't set up: set GDRIVE_FOLDER and GDRIVE_TOKEN on the pod.")
    if drive.problem():
        raise web.HTTPBadRequest(text=drive.problem())
    await drive.SYNC.now()
    return web.json_response(drive.SYNC.view())


ROUTES = (
    ("GET", "/comfyui-gstudio", page),
    ("GET", "/comfyui-gstudio/", page_slash),
    ("GET", "/gstudio/api/all", get_all),
    ("PUT", "/gstudio/api/library", put_library),
    ("POST", "/gstudio/api/subjects", add_subject),
    ("PUT", "/gstudio/api/subjects/order", order_subjects),
    ("PATCH", "/gstudio/api/subjects/{id}", update_subject),
    ("POST", "/gstudio/api/subjects/{id}/images", add_pictures),
    ("DELETE", "/gstudio/api/subjects/{id}", delete_subject),
    ("GET", "/gstudio/api/pictures/{file}", picture),
    ("PUT", "/gstudio/api/refs", put_refs),
    ("GET", "/gstudio/api/drive", get_drive),
    ("POST", "/gstudio/api/drive/sync", sync_drive),
)


def install():
    from server import PromptServer

    drive.SYNC.local = data_dir()
    drive.SYNC.before_push = unused_pictures
    routes = PromptServer.instance.routes
    for method, path, handler in ROUTES:
        routes.route(method, path)(handler)
    routes.static("/comfyui-gstudio/static/", APP_DIR)
    why = drive.problem()
    LOG.info("gstudio: open /comfyui-gstudio. Google Drive: %s", "off (GDRIVE_FOLDER and GDRIVE_TOKEN aren't set)"
             if why == "off" else why or "on, folder gstudio")
