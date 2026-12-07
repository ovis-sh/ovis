package sh.ovis.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import org.junit.Test;

public class OvisClipboardTest {
    @Test
    public void validatesTextLengthAndPresence() {
        assertFalse(OvisClipboardPlugin.isValidText(null));
        assertTrue(OvisClipboardPlugin.isValidText(""));
        assertTrue(OvisClipboardPlugin.isValidText("hello terminal"));
        assertTrue(OvisClipboardPlugin.isValidText("a".repeat(OvisClipboardPlugin.MAX_TEXT_CHARS)));
        assertFalse(OvisClipboardPlugin.isValidText("a".repeat(OvisClipboardPlugin.MAX_TEXT_CHARS + 1)));
    }

    @Test
    public void readsStreamsUpToLimitAndRejectsOversizedPayloads() throws Exception {
        byte[] exact = new byte[] {1, 2, 3, 4};
        assertArrayEquals(exact, OvisClipboardPlugin.readBounded(new ByteArrayInputStream(exact), 4));
        assertNull(OvisClipboardPlugin.readBounded(new ByteArrayInputStream(exact), 3));
        assertArrayEquals(new byte[0], OvisClipboardPlugin.readBounded(new ByteArrayInputStream(new byte[0]), 4));
    }
}
