---
name: comfy
description: Start, find or diagnose the ComfyUI server the Komfy app consumes (Tailscale instance). Use when the server is offline, when a live /object_info or /queue check needs it, or when the launch command has been forgotten. Triggers on "/comfy", "start ComfyUI", "lance ComfyUI", "serveur hors ligne".
argument-hint: "[sdpa|split|subquad] [local]"
---

Launch Komfy's ComfyUI server. With subagents available, hand this to
**comfy-server**; otherwise follow its instructions yourself:
[`comfy-server.md`](../../../.claude/agents/comfy-server.md).

The canonical launch is `scripts/start-comfy.sh` (also `npm run comfy`). It
resolves the Tailscale IP itself and encodes the machine's tuned flags: do
**not** rebuild the command by hand unless the script is missing.

Because the script `exec`s ComfyUI in the **foreground**, run it in the
background and capture the log, then run the agent's checks:

- Tailscale is up (`tailscale status`);
- no instance already listening on the port before launch;
- after launch, `curl http://$(tailscale ip -4):<port>/queue` answers.

Pass any argument you were given straight through to the script
(e.g. `split` for the memory-saving backend, `sdpa local` to bind 127.0.0.1).

Never expose the server outside the tailnet (see AGENTS.md and the README §Security).
