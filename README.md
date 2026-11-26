# gstudio

A simple prompt builder for MiniMax H3 videos, as a ComfyUI custom node. Open it at **`/comfyui-gstudio`** on your
ComfyUI (or View → Open gstudio in ComfyUI's menu).

It renders through [MiniMax H3 Vision](https://github.com/Timster666/comfyui-minimax-h3-vision), which must be
installed in the same ComfyUI. gstudio uses only Vision's routes (see Vision's `API.md`) and changes nothing in it.
Videos made here show in Vision's gallery too, and the other way round.

## Using it

- **Subjects**: press **+** to add a person with a name, a gender and up to 9 pictures. Click subjects to use them;
  their pictures go to H3 as `<Picture 1>`, `<Picture 2>` and so on, in the order you picked them.
- **Prompt choices**: click a choice (Dance, Happy, Beach, Close-up…) and one of its prompt parts is picked at random.
  ⟳ on a picked choice, or **Reroll**, picks another part. One choice per category, unless the category allows several.
- **Prompt**: put together from the picks, in category order. You can edit it by hand before pressing **Generate**
  (Ctrl/⌘ + Enter); **Rebuild from choices** goes back to the built one.
- **Edit** (above the choices): rename, delete and drag categories and choices, add new ones, and click a choice to
  write its prompt parts (1 to 10).
- **Videos** on the right, newest first: they play on hover; a render shows its live preview with **Cancel**. Choose
  1 to 4 per row at the top.
- **Settings** (gear): Low/Medium/High sizes, steps, seed, sound, LoRAs, Vision's model downloader, Google Drive,
  library download/upload, and restarting ComfyUI.

### Words in prompt parts

| Write | Becomes |
|---|---|
| `{subject}` / `{Subject}` | `the woman in <Picture 1>` the first time, then `the woman`; with no subject, `a person` |
| `{they}` `{them}` `{their}` | she/her/her, he/him/his or they/them/their, from the subject's gender |

A capital first letter (`{Their}`) gives a capital. With subjects picked and no `{subject}` in any part, the prompt
starts with "The video shows the woman in <Picture 1>."

## Where things are saved

On the pod, in `ComfyUI/user/gstudio/`: `library.json` (the prompt choices), `subjects.json` and `subjects/` (the
pictures). Picked choices and video settings are kept in the browser.

**Google Drive**: gstudio uses the same `GDRIVE_FOLDER` and `GDRIVE_TOKEN` pod variables as Vision. Everything above is
copied to a `gstudio` folder inside that Drive folder a few seconds after each change, and fetched when ComfyUI
starts, so a new pod picks up where the last one left off. Nothing is sent up until Drive's copy has been fetched once,
and a deleted picture is moved to `gstudio_trash` rather than deleted.

## Updating on the pod

```bash
cd /workspace/ComfyUI/custom_nodes/comfyui-gstudio && git pull
```

Then restart ComfyUI (Settings → ComfyUI → Restart) for server changes; a page reload is enough for changes in `app/`.
