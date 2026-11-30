#!/usr/bin/env node
/*
 * Stops every running Komfy supervisor: `npm run supervisor:stop`.
 *
 * 1. Stops the boot service first, otherwise the OS service manager respawns
 *    the process right after it is killed (launchd KeepAlive, systemd
 *    Restart). The service stays installed and starts again at next login.
 * 2. Kills every remaining process whose command line runs
 *    server/supervisor/index.js (foreground `npm run supervisor`, leftovers).
 *
 * ComfyUI itself keeps running: the supervisor spawns it detached.
 */
'use strict';

const { spawnSync } = require('node:child_process');

const IS_WIN = process.platform === 'win32';
const MATCH = /supervisor[\\/]index\.js/;

function run(cmd, args) {
  const res = spawnSync(cmd, args, { encoding: 'utf8' });
  return { ok: !res.error && res.status === 0, out: res.stdout || '', err: res.stderr || '' };
}

function powershell(command) {
  const res = run('pwsh', ['-NoProfile', '-Command', command]);
  return res.ok || res.out ? res : run('powershell', ['-NoProfile', '-Command', command]);
}

/** Stops the service registered by server/supervisor/install/. */
function stopService() {
  if (process.platform === 'darwin') {
    const uid = process.getuid();
    return run('launchctl', ['bootout', `gui/${uid}/com.komfy.supervisor`]).ok
      ? `launchd service stopped. Start it again with:\n  launchctl bootstrap gui/${uid} ~/Library/LaunchAgents/com.komfy.supervisor.plist`
      : null;
  }
  if (process.platform === 'linux') {
    const active = run('systemctl', ['--user', 'is-active', 'komfy-supervisor']).out.trim() === 'active';
    return active && run('systemctl', ['--user', 'stop', 'komfy-supervisor']).ok
      ? 'systemd service stopped. Start it again with:\n  systemctl --user start komfy-supervisor'
      : null;
  }
  if (IS_WIN) {
    const state = powershell(
      '(Get-ScheduledTask -TaskName KomfySupervisor -ErrorAction SilentlyContinue).State',
    ).out.trim();
    return state === 'Running' && powershell('Stop-ScheduledTask -TaskName KomfySupervisor').ok
      ? 'Scheduled task stopped. Start it again with:\n  Start-ScheduledTask -TaskName KomfySupervisor'
      : null;
  }
  return null;
}

/** PIDs of the processes running the supervisor, this script excluded. */
function findPids() {
  const rows = IS_WIN
    ? powershell(
        "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }",
      ).out
    : run('ps', ['-ax', '-o', 'pid=,command=']).out;
  return rows
    .split(/\r?\n/)
    .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
    .filter((m) => m && MATCH.test(m[2]) && Number(m[1]) !== process.pid)
    .map((m) => Number(m[1]));
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function kill(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch {
    // already gone
  }
}

async function main() {
  const serviceMsg = stopService();
  if (serviceMsg) console.log(serviceMsg);

  const pids = findPids();
  pids.forEach((pid) => kill(pid, 'SIGTERM'));

  // Give them 3 s to exit, then force the stragglers.
  const deadline = Date.now() + 3000;
  while (pids.some(alive) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  const stubborn = pids.filter(alive);
  stubborn.forEach((pid) => kill(pid, 'SIGKILL'));

  if (pids.length) {
    console.log(`Killed supervisor process(es): ${pids.join(', ')}${stubborn.length ? ` (forced: ${stubborn.join(', ')})` : ''}`);
  } else if (!serviceMsg) {
    console.log('No supervisor running.');
  }
}

main();
