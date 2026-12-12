package sh.ovis.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Base64;
import java.util.concurrent.TimeUnit;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The bridge registry read as Ovis on a PC reads it: what the phone refuses before it sends anything there. */
public class RegistryCheckTest {
    private static final String BRIDGES = "/home/me/.ovis/bridges";

    private static SshFailure refusal(String answer) {
        try {
            RegistryCheck.require(answer);
            return null;
        } catch (SshFailure refused) {
            return refused;
        }
    }

    private static String body(String path, String text) {
        return "BODY " + path + " " + Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8));
    }

    @Test
    public void refusesEveryPathThePcFoundUnsafeAndNamesIt() {
        // what the script prints for a registration writable by anyone, a link, carrying an ACL, on an NFSv4 mount, or
        // whose open file is not the one its path names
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
    public void refusesABodyThatIsNoRegistrationWithItsPath() {
        // as remote-host.ts parseDescriptors: past 16 KiB, not a JSON object, no slot named, or not base64 at all
        String[] bodies = {
            body(BRIDGES + "/big.json", "{\"socket_path\":\"/h/herdr.sock\",\"pad\":\"" + "x".repeat(16 * 1024) + "\"}"),
            body(BRIDGES + "/list.json", "[]"),
            body(BRIDGES + "/slotless.json", "{\"port\":7400}"),
            body(BRIDGES + "/empty.json", ""),
            "BODY " + BRIDGES + "/garbled.json %%%",
        };
        for (String line : bodies) {
            SshFailure refused = refusal("Linux\nx86_64\n" + line + "\n");
            assertNotNull(line, refused);
            assertEquals("registry-unsafe", refused.kind);
            assertTrue(refused.getMessage(), line.startsWith("BODY " + refused.getMessage() + " "));
        }
    }

    @Test
    public void takesAnAnswerWithNothingUnsafe() {
        assertNull(refusal("Linux\nx86_64\n" + body(BRIDGES + "/a1.json", "{\"port\":7400,\"pid\":1,\"socket_path\":\"/h/herdr.sock\"}") + "\nlauncher=plugin\n"));
        assertNull(refusal("Linux\nx86_64\nD {\"port\":7317,\"pid\":1}\nUNSAFE \nlauncher=none\n"));
    }

    @Rule
    public final TemporaryFolder homes = new TemporaryFolder();

    /**
     * The phone's registry read, run by this machine's sh with a fresh HOME after `setup`. An old bridge's registration of
     * port 7317 is in place at the old path ($r); `new` writes a new bridge's, of port 7400, in the new folder ($n). `$$` is
     * a live PID there.
     */
    private String read(String setup) throws IOException, InterruptedException {
        Path home = homes.newFolder().toPath();
        String script = "umask 077; chmod 700 \"$HOME\"; r=\"$HOME/.config/herdr-web-ui/bridges\"; n=\"$HOME/.ovis/bridges\"; mkdir -p \"$r\"; " +
            "printf '{\"port\":7317,\"pid\":%s,\"socket_path\":\"/h/.config/herdr/herdr.sock\"}' \"$$\" > \"$r/a1.json\"; " +
            "new() { mkdir -p \"$n\" && printf '{\"port\":7400,\"pid\":%s,\"socket_path\":\"/h/.config/herdr/herdr.sock\"}' \"${1:-$$}\" > \"$n/a1.json\"; }; " +
            setup + "; " + RegistryCheck.READ;
        ProcessBuilder builder = new ProcessBuilder("sh", "-c", script).redirectErrorStream(true);
        builder.environment().put("HOME", home.toString());
        Process sh = builder.start();
        sh.getOutputStream().close();
        String answer = new String(sh.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertTrue("the read did not end", sh.waitFor(20, TimeUnit.SECONDS));
        return answer.replace(home.toRealPath().toString(), "~").replace(home.toString(), "~");
    }

    private static int port(String answer) {
        return SshLink.parseDiscovery("Linux\nx86_64\n" + answer).port;
    }

    @Test
    public void takesTheNewFoldersRegistrationAndNeverTheOldOne() throws Exception {
        String answer = read("new");
        assertNull(answer, refusal(answer));
        assertEquals(answer, 7400, port(answer));
        assertFalse(answer, answer.contains("7317"));
    }

    @Test
    public void aNewFolderWhoseBridgeIsGoneStillKeepsTheOldPathUnread() throws Exception {
        String answer = read("new 2147483646");
        assertNull(answer, refusal(answer));
        assertEquals(answer, 0, port(answer));
        assertFalse(answer, answer.contains("7317"));
    }

    @Test
    public void refusesANewRegistrationAnyoneMayWriteAndNeverTriesTheOldPath() throws Exception {
        String answer = read("new; chmod 666 \"$n/a1.json\"");
        assertEquals("~/.ovis/bridges/a1.json", refusal(answer).getMessage());
        assertFalse(answer, answer.contains("7317"));
    }

    @Test
    public void refusesANewBridgesFolderAnyoneMayWrite() throws Exception {
        assertEquals("~/.ovis/bridges", refusal(read("new; chmod 777 \"$n\"")).getMessage());
    }

    @Test
    public void refusesANewRegistrationThatIsALink() throws Exception {
        String answer = read("new; mv \"$n/a1.json\" \"$HOME/elsewhere.json\"; ln -s \"$HOME/elsewhere.json\" \"$n/a1.json\"");
        assertEquals("~/.ovis/bridges/a1.json", refusal(answer).getMessage());
        assertEquals(answer, 0, port(answer));
    }

    @Test
    public void refusesANewRegistrationThatIsNoneOrTooBig() throws Exception {
        assertEquals("~/.ovis/bridges/a1.json", refusal(read("new; printf '[]' > \"$n/a1.json\"")).getMessage());
        assertEquals("~/.ovis/bridges/a1.json", refusal(read("new; head -c 20000 /dev/zero | tr '\\0' ' ' > \"$n/a1.json\"")).getMessage());
    }

    @Test
    public void aHomeFolderOthersMayChangeRefusesAndTheOldPathIsNotTried() throws Exception {
        String answer = read("new; chmod 770 \"$HOME\"");
        SshFailure refused = refusal(answer);
        assertEquals("home-unsafe", refused.kind);
        assertEquals("~", refused.getMessage());
        assertFalse(answer, answer.contains("7317"));
    }

    @Test
    public void withNoNewRegistrationTheOldPathIsReadWithTodaysChecks() throws Exception {
        assertEquals(7317, port(read("true")));
        assertEquals(7317, port(read("mkdir -p \"$n\"")));
        // an old bridge's registration others may write is still read, as the phones read it before the new folder
        String shared = read("chmod 666 \"$r/a1.json\"");
        assertNull(shared, refusal(shared));
        assertEquals(shared, 7317, port(shared));
        assertEquals(0, port(read("mv \"$r/a1.json\" \"$HOME/elsewhere.json\"; ln -s \"$HOME/elsewhere.json\" \"$r/a1.json\"")));
    }
}
