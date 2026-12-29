// Replaces this process with the program in its arguments, telling macOS that program answers for its
// own permissions (S-13 v3). Reading Messages needs Full Disk Access; without this, macOS would look
// for it on Lane48, and every command an agent runs would have it too. imsg keeps its own grant.
import { dlopen, FFIType as T, ptr } from "bun:ffi";
const { symbols: c } = dlopen("libSystem.B.dylib", {
  posix_spawnattr_init: { args: [T.ptr], returns: T.i32 },
  posix_spawnattr_setflags: { args: [T.ptr, T.i16], returns: T.i32 },
  responsibility_spawnattrs_setdisclaim: { args: [T.ptr, T.i32], returns: T.i32 },
  posix_spawn: { args: [T.ptr, T.ptr, T.ptr, T.ptr, T.ptr, T.ptr], returns: T.i32 },
});
const keep = [], z = (s) => { const b = Buffer.from(`${s}\0`); keep.push(b); return b; };
const list = (all) => { const a = new BigUint64Array(all.length + 1); all.forEach((s, i) => (a[i] = BigInt(ptr(z(s))))); keep.push(a); return a; };
const argv = process.argv.slice(2), attr = new BigUint64Array(1), pid = new Int32Array(1);
if (c.posix_spawnattr_init(ptr(attr)) || c.posix_spawnattr_setflags(ptr(attr), 0x40) || c.responsibility_spawnattrs_setdisclaim(ptr(attr), 1)) process.exit(70);
c.posix_spawn(ptr(pid), ptr(z(argv[0])), null, ptr(attr), ptr(list(argv)), ptr(list(Object.entries(process.env).map(([k, v]) => `${k}=${v}`))));
process.exit(71); // only reached when the program could not start
