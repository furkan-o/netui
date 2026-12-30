// Shared helpers for netui's gateway rpcd plugins and netui-agent.
// Keeps atomic file writes, bounded pipe reads, JSON parsing, job liveness
// checks (PID-reuse safe), random token generation, and shell quoting in one
// place.

'use strict';

import { readfile, writefile, open, popen, chmod, rename, unlink, access } from 'fs';

const MAX_PIPE_BYTES = 1048576;
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function shellquote(s) {
	return `'${replace(`${s ?? ''}`, "'", "'\\''")}'`;
}

function parse_json(s) {
	try {
		return length(s) ? json(s) : null;
	}
	catch (e) {
		return null;
	}
}

function read_limit(path, max_bytes) {
	const f = open(path, 'r');
	if (!f)
		return null;
	const out = f.read(max_bytes ?? 65536);
	f.close();
	return out;
}

function read_json(path, fallback) {
	try {
		const raw = readfile(path);
		if (!raw)
			return fallback ?? null;
		const parsed = json(raw);
		return parsed ?? fallback ?? null;
	}
	catch (e) {
		return fallback ?? null;
	}
}

function write_atomic(path, text, mode) {
	const tmp = `${path}.new`;
	writefile(tmp, '');
	if (mode != null)
		chmod(tmp, mode);
	const wrote = writefile(tmp, text);
	if (wrote == null || wrote != length(text)) {
		unlink(tmp);
		return false;
	}
	if (!rename(tmp, path)) {
		unlink(tmp);
		return false;
	}
	return true;
}

function sh_raw(cmd, max_bytes) {
	const p = popen(cmd);
	if (!p)
		return null;
	const limit = max_bytes ?? MAX_PIPE_BYTES;
	let out = '';
	while (length(out) < limit) {
		const want = limit - length(out);
		const chunk = p.read(want < 65536 ? want : 65536);
		if (!length(chunk))
			break;
		out += chunk;
	}
	p.close();
	return out;
}

function sh(cmd, max_bytes) {
	const out = sh_raw(cmd, max_bytes);
	return out == null ? '' : trim(out);
}

// PID-reuse safe check for detached background jobs using a pid file, optional
// exit marker, and expected substring in /proc/<pid>/cmdline.
function job_running(dir, marker, pid_file) {
	const exit_path = `${dir}/exit`;
	if (!pid_file && access(exit_path))
		return false;
	const pid = trim(readfile(pid_file ?? `${dir}/pid`) ?? '');
	if (!match(pid, /^[0-9]+$/))
		return false;
	return index(readfile(`/proc/${pid}/cmdline`) ?? '', marker ?? dir) >= 0;
}

function random_alnum(n) {
	const f = open('/dev/urandom', 'r');
	if (!f)
		return null;
	let out = '';
	while (length(out) < n) {
		const chunk = f.read(n * 2);
		if (!length(chunk))
			break;
		for (let i = 0; i < length(chunk) && length(out) < n; i++) {
			const c = ord(chunk, i);
			// Reject values >= 248 (62 * 4) to avoid modulo bias.
			if (c < 248)
				out += substr(ALNUM, c % 62, 1);
		}
	}
	f.close();
	return length(out) == n ? out : null;
}

// Shell wrapper running `cmd` with a watchdog that kills its own sleep child on exit.
function bounded_sh(cmd, timeout_s) {
	const s = int(timeout_s);
	return `( ${cmd} ) & p=$!; (sleep ${s} & sp=$!; trap 'kill $sp 2>/dev/null; exit' TERM; wait $sp && kill $p) >/dev/null 2>&1 & w=$!; wait $p; r=$?; kill $w 2>/dev/null; wait $w 2>/dev/null; exit $r`;
}

return {
	MAX_PIPE_BYTES,
	shellquote,
	parse_json,
	read_limit,
	read_json,
	write_atomic,
	sh,
	sh_raw,
	job_running,
	random_alnum,
	bounded_sh,
};
