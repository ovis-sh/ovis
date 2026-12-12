package sh.ovis.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The bridge registry read as Ovis on a PC reads it: what the phone refuses before it sends anything there. */
public class RegistryCheckTest {
    private static final String BRIDGES = "/home/me/.config/herdr-web-ui/bridges";

    private static SshFailure refusal(String answer) {
        try {
            RegistryCheck.require(answer);
            return null;
        } catch (SshFailure refused) {
            return refused;
        }
    }

    @Test
    public void refusesEveryPathThePcFoundUnsafeAndNamesIt() {
        // what the script prints for a registration writable by anyone, a link, writable by a group that is not the
        // account's own, carrying an ACL (`ls` marks `+`), or whose open file is not the one its path names
        for (String path : new String[] { BRIDGES + "/world.json", BRIDGES + "/link.json", BRIDGES, BRIDGES + "/acl.json", BRIDGES + "/swapped.json" }) {
            SshFailure refused = refusal("Linux\nx86_64\nUNSAFE " + path + "\nlauncher=plugin\n");
            assertNotNull(path, refused);
            assertEquals("registry-unsafe", refused.kind);
            assertEquals(path, refused.getMessage());
            assertEquals(path, refused.command);
        }
    }

    @Test
    public void refusesAHomeFolderOthersMayChangeWithTheCommandThatFixesIt() {
        SshFailure refused = refusal("Linux\nx86_64\nHOMEUNSAFE /home/me\nlauncher=plugin\n");
        assertNotNull(refused);
        assertEquals("home-unsafe", refused.kind);
        assertEquals("/home/me", refused.getMessage());
        assertEquals("chmod g-w,o-w ~", refused.command);
        assertEquals("home-unsafe", refusal("UNSAFE " + BRIDGES + "\nHOMEUNSAFE /home/me\n").kind);
    }

    @Test
    public void refusesAPathTheAccountsGroupMayWrite() {
        SshFailure refused = refusal("Linux\nx86_64\nGROUPWRITE " + BRIDGES + "/a1.json\n");
        assertNotNull(refused);
        assertEquals(BRIDGES + "/a1.json", refused.getMessage());
    }

    @Test
    public void namesTheUnsafePathBeforeAGroupWritableOne() {
        assertEquals(BRIDGES + "/b.json", refusal("GROUPWRITE " + BRIDGES + "/a.json\nUNSAFE " + BRIDGES + "/b.json\n").getMessage());
    }

    @Test
    public void takesAnAnswerWithNothingUnsafe() {
        assertNull(refusal("Linux\nx86_64\nD {\"port\":7317,\"pid\":1}\nlauncher=plugin\n"));
        assertNull(refusal("Linux\nx86_64\nUNSAFE \nlauncher=none\n"));
    }

    @Rule
    public final TemporaryFolder homes = new TemporaryFolder();

    private String read(String setup) throws IOException, InterruptedException {
        return read(setup, RegistryCheck.READ);
    }

    /**
     * `command` run by this machine's sh with a fresh HOME after `setup`, an old bridge's registration of port 7317 at the
     * old path in place; `$$` is a live PID there.
     */
    private String read(String setup, String command) throws IOException, InterruptedException {
        Path home = homes.newFolder().toPath();
        String script = "umask 077; chmod 700 \"$HOME\"; r=\"$HOME/.config/herdr-web-ui/bridges\"; mkdir -p \"$r\"; " +
            "printf '{\"port\":7317,\"pid\":%s,\"socket_path\":\"/h/.config/herdr/herdr.sock\"}' \"$$\" > \"$r/a1.json\"; " +
            setup + "; " + command;
        ProcessBuilder builder = new ProcessBuilder("sh", "-c", script).redirectErrorStream(true);
        builder.environment().put("HOME", home.toString());
        Process sh = builder.start();
        sh.getOutputStream().close();
        String answer = new String(sh.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertTrue("the read did not end", sh.waitFor(20, TimeUnit.SECONDS));
        return answer.replace(home.toRealPath().toString(), "~").replace(home.toString(), "~");
    }

    @Test
    public void readsARegistrationOnlyItsAccountMayWrite() throws Exception {
        String answer = read("true");
        assertNull(answer, refusal(answer));
        assertEquals(answer, 7317, SshLink.parseDiscovery("Linux\nx86_64\n" + answer).port);
    }

    @Test
    public void refusesARegistrationAnyoneMayWrite() throws Exception {
        assertEquals("~/.config/herdr-web-ui/bridges/a1.json", refusal(read("chmod 666 \"$r/a1.json\"")).getMessage());
    }

    @Test
    public void refusesABridgesFolderAnyoneMayWrite() throws Exception {
        assertEquals("~/.config/herdr-web-ui/bridges", refusal(read("chmod 777 \"$r\"")).getMessage());
    }

    /** What the PC's strict read of the new folder prints, stood in for: a live registration of port 7400. */
    private static final String NEW_LIVE = "printf '{\"port\":7400,\"pid\":%s,\"socket_path\":\"/h/.config/herdr/herdr.sock\"}\\n' \"$$\"";
    private static final String NEW_DEAD = "printf '{\"port\":7400,\"pid\":2147483646}\\n'";
    private static final String NEW_UNSAFE = "printf 'UNSAFE %s\\n' \"$HOME/.ovis/bridges\"";
    private static final String HOME_UNSAFE = "printf 'HOMEUNSAFE %s\\n' \"$HOME\"";

    @Test
    public void aHomeFolderOthersMayChangeRefusesAndTheOldPathIsNotTried() throws Exception {
        String answer = read("true", RegistryCheck.reading(HOME_UNSAFE));
        SshFailure refused = refusal(answer);
        assertEquals("home-unsafe", refused.kind);
        assertEquals("~", refused.getMessage());
        assertFalse(answer, answer.contains("7317"));
    }

    @Test
    public void takesTheNewFoldersRegistrationAndNeverTheOldOne() throws Exception {
        String answer = read("true", RegistryCheck.reading(NEW_LIVE));
        assertNull(answer, refusal(answer));
        assertEquals(answer, 7400, SshLink.parseDiscovery("Linux\nx86_64\n" + answer).port);
        assertFalse(answer, answer.contains("7317"));
    }

    @Test
    public void aNewFolderWhoseBridgeIsGoneStillKeepsTheOldPathUnread() throws Exception {
        String answer = read("true", RegistryCheck.reading(NEW_DEAD));
        assertEquals(answer, 0, SshLink.parseDiscovery("Linux\nx86_64\n" + answer).port);
    }

    @Test
    public void anUnsafeNewFolderRefusesWithItsPathAndTheOldPathIsNotTried() throws Exception {
        String answer = read("true", RegistryCheck.reading(NEW_UNSAFE));
        assertEquals("~/.ovis/bridges", refusal(answer).getMessage());
        assertFalse(answer, answer.contains("7317"));
    }

    @Test
    public void withNoNewRegistrationTheOldPathIsReadWithTodaysChecks() throws Exception {
        assertEquals(7317, SshLink.parseDiscovery("Linux\nx86_64\n" + read("true", RegistryCheck.reading("true"))).port);
        // an old bridge's registration others may write is still read, as the phones read it before the new folder
        String shared = read("chmod 666 \"$r/a1.json\"", RegistryCheck.reading("true"));
        assertNull(shared, refusal(shared));
        assertEquals(shared, 7317, SshLink.parseDiscovery("Linux\nx86_64\n" + shared).port);
        String linked = read("mv \"$r/a1.json\" \"$HOME/elsewhere.json\"; ln -s \"$HOME/elsewhere.json\" \"$r/a1.json\"", RegistryCheck.reading("true"));
        assertEquals(linked, 0, SshLink.parseDiscovery("Linux\nx86_64\n" + linked).port);
    }

    @Test
    public void refusesARegistrationThatIsALink() throws Exception {
        String answer = read("mv \"$r/a1.json\" \"$HOME/elsewhere.json\"; ln -s \"$HOME/elsewhere.json\" \"$r/a1.json\"");
        assertEquals("~/.config/herdr-web-ui/bridges/a1.json", refusal(answer).getMessage());
        assertEquals(answer, 0, SshLink.parseDiscovery("Linux\nx86_64\n" + answer).port);
    }
}
