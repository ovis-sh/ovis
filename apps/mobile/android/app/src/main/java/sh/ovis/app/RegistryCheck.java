package sh.ovis.app;

/**
 * The PC's bridge registry, read as Ovis on a PC reads it (apps/host/services/machines/remote-host.ts POSIX_REGISTRATIONS,
 * carried here byte for byte; apps/host/services/machines/registry-script-copies.test.ts holds every copy to it): each
 * registration only from paths no other account can change, in the same command that reads it. A path the PC finds
 * unsafe refuses the whole PC before the phone sends anything there, as iOS's RegistryCheck.swift does.
 */
final class RegistryCheck {
    private RegistryCheck() {}

    static final String SCRIPT = "ovis_uid=$(id -u); ovis_gid=$(id -g); ovis_stop=; ovis_grp=; ovis_acl() { if command -v getfacl >/dev/null 2>&1; then o=$(getfacl -p -- \"$1\" 2>/dev/null) || return 0; printf '%s\\n' \"$o\" | grep -Eq '^(user|group):[^:]+:|^mask::'; return $?; fi; if command -v python3 >/dev/null 2>&1; then o=$(python3 -c 'import os,sys; a=os.listxattr(sys.argv[1]) if hasattr(os,\"listxattr\") else None; print(\"unknown\" if a is None else (\"acl\" if any(x.startswith(\"system.posix_acl\") for x in a) else \"none\"))' \"$1\" 2>/dev/null); test \"$o\" != none; return $?; fi; return 0; }; ovis_check() { if test -z \"$(find -L \"$1\" -maxdepth 0 \\( -user \"$ovis_uid\" -o -user 0 \\) -print 2>/dev/null)\" || test -n \"$(find -L \"$1\" -maxdepth 0 -perm -002 -print 2>/dev/null)\" || ls -ldL \"$1\" 2>/dev/null | cut -c11 | grep -q '+'; then printf 'UNSAFE %s\\n' \"$2\"; ovis_stop=1; return 1; fi; if test -n \"$(find -L \"$1\" -maxdepth 0 -perm -020 -print 2>/dev/null)\"; then if test \"$(stat -L -c %g \"$1\" 2>/dev/null || stat -L -f %g \"$1\")\" = \"$ovis_gid\" && ! ovis_acl \"$1\"; then printf 'GROUPWRITE %s\\n' \"$2\"; ovis_grp=1; else printf 'UNSAFE %s\\n' \"$2\"; ovis_stop=1; return 1; fi; fi; }; ovis_home=$(cd -P \"$HOME\" 2>/dev/null && pwd -P); ovis_chain() { p=$1; while :; do ovis_check \"$p\" \"$p\" || return 1; test \"$p\" = \"$ovis_home\" && return 0; test \"$p\" = / && return 0; p=$(dirname \"$p\"); done; }; ovis_read() { ovis_check /dev/fd/3 \"$1\" || return 1; if test \"$(stat -L -c %d:%i /dev/fd/3 2>/dev/null || stat -L -f %d:%i /dev/fd/3)\" != \"$(stat -c %d:%i \"$1\" 2>/dev/null || stat -f %d:%i \"$1\")\"; then printf 'UNSAFE %s\\n' \"$1\"; ovis_stop=1; return 1; fi; cat <&3; printf '\\n'; }; r=\"$HOME/.config/herdr-web-ui/bridges\"; if test -d \"$r\" && test -n \"$ovis_home\"; then if test -L \"$r\"; then printf 'UNSAFE %s\\n' \"$r\"; ovis_stop=1; else for d in \"$HOME\" \"$HOME/.config\" \"$HOME/.config/herdr-web-ui\" \"$r\"; do ovis_chain \"$(cd -P \"$d\" && pwd -P)\" || break; done; fi; if test -z \"$ovis_stop\"; then for f in \"$r/\"*.json; do test -e \"$f\" || test -L \"$f\" || continue; if test -L \"$f\" || ! test -f \"$f\"; then printf 'UNSAFE %s\\n' \"$f\"; ovis_stop=1; break; fi; ovis_read \"$f\" 3<\"$f\" || { test -n \"$ovis_stop\" || { printf 'UNSAFE %s\\n' \"$f\"; ovis_stop=1; }; break; }; done; fi; if test -n \"$ovis_grp\" && test -z \"$ovis_stop\"; then printf 'GROUPOWNER %s %s\\n' \"$(id -un)\" \"$ovis_gid\"; for e in group passwd nsswitch.conf; do printf 'ACCOUNTS %s %s\\n' \"$e\" \"$(head -c 1048577 \"/etc/$e\" 2>/dev/null | base64 | tr -d '\\n')\"; done; fi; fi";

    /** The phone's read of the PC's registrations: {@link #reading} with the PC's own script. */
    static final String READ = reading(SCRIPT);

    /**
     * An old bridge's registrations read as the phones read them before the new folder: a file that is not a link, its
     * bridge alive (kill -0), each as a `D <json>` line.
     */
    static final String LEGACY =
        "for f in \"$HOME/.config/herdr-web-ui/bridges/\"*.json; do test -f \"$f\" && test ! -L \"$f\" || continue; " +
        "c=$(head -c 16384 \"$f\" | tr -d '\\n'); pid=$(printf '%s' \"$c\" | sed -n 's/.*\"pid\":\\([0-9][0-9]*\\).*/\\1/p'); " +
        "test -n \"$pid\" && kill -0 \"$pid\" 2>/dev/null && printf 'D %s\\n' \"$c\"; done";

    /**
     * `strict`'s answer (the PC's own read of the new folder), each registration whose bridge is alive as a `D <json>`
     * line and every other line as printed; only when it printed no registration and refused nothing, an old bridge's
     * registrations ({@link #LEGACY}). A refused new folder never falls back to the old path. A zsh login shell (a Mac's)
     * keeps a glob that matches nothing as sh does, instead of ending the whole command.
     */
    static String reading(String strict) {
        return "test -z \"${ZSH_VERSION:-}\" || setopt nonomatch; { " + strict + "; } | { ovis_seen=; while IFS= read -r l; do case \"$l\" in " +
            "'{'*) ovis_seen=1; pid=$(printf '%s' \"$l\" | sed -n 's/.*\"pid\":\\([0-9][0-9]*\\).*/\\1/p'); test -n \"$pid\" && kill -0 \"$pid\" 2>/dev/null && printf 'D %s\\n' \"$l\";; " +
            "'UNSAFE '*|'HOMEUNSAFE '*|'GROUPWRITE '*) ovis_seen=1; printf '%s\\n' \"$l\";; " +
            "*) printf '%s\\n' \"$l\";; esac; done; test -n \"$ovis_seen\" || " + LEGACY + "; }; ";
    }

    /** What fixes a home folder other accounts may change, run on the PC (apps/host/services/machines/machine-setup.ts homeUnsafe). */
    static final String HOME_FIX = "chmod g-w,o-w ~";

    /**
     * Refuses an answer that names a path another account could change: first a home folder (`HOMEUNSAFE`, as
     * remote-host.ts refuseUnsafe orders them) as `home-unsafe` with the command that fixes it, then any other path
     * (`UNSAFE`, then `GROUPWRITE`, which the phone does not prove private) as `registry-unsafe` with that path.
     */
    static void require(String answer) throws SshFailure {
        String[] lines = answer.split("\n", -1);
        String home = marked(lines, "HOMEUNSAFE ");
        if (home != null) throw new SshFailure("home-unsafe", home, HOME_FIX);
        for (String marker : new String[] { "UNSAFE ", "GROUPWRITE " }) {
            String path = marked(lines, marker);
            if (path != null) throw new SshFailure("registry-unsafe", path, path);
        }
    }

    /** The path the first `marker` line with one names, or null. */
    private static String marked(String[] lines, String marker) {
        for (String line : lines) {
            if (!line.startsWith(marker)) continue;
            String path = line.substring(marker.length()).trim();
            if (!path.isEmpty()) return path;
        }
        return null;
    }
}
