package sh.ovis.app;

import static org.junit.Assert.assertEquals;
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

    /** The phone's registry read, run by this machine's sh after `setup`, with a fresh HOME; `$$` is a live PID there. */
    private String read(String setup) throws IOException, InterruptedException {
        Path home = homes.newFolder().toPath();
        String script = "umask 077; chmod 700 \"$HOME\"; r=\"$HOME/.config/herdr-web-ui/bridges\"; mkdir -p \"$r\"; " +
            "printf '{\"port\":7317,\"pid\":%s,\"socket_path\":\"/h/.config/herdr/herdr.sock\"}' \"$$\" > \"$r/a1.json\"; " +
            setup + "; " + RegistryCheck.READ;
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

    @Test
    public void refusesARegistrationThatIsALink() throws Exception {
        String answer = read("mv \"$r/a1.json\" \"$HOME/elsewhere.json\"; ln -s \"$HOME/elsewhere.json\" \"$r/a1.json\"");
        assertEquals("~/.config/herdr-web-ui/bridges/a1.json", refusal(answer).getMessage());
        assertEquals(answer, 0, SshLink.parseDiscovery("Linux\nx86_64\n" + answer).port);
    }
}
