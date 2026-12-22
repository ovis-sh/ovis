package sh.ovis.push;

import static org.junit.Assert.*;

import java.util.Arrays;
import java.util.Collections;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

/** The iOS twin: PcSlotsTests in OvisPushCore. */
public class PcSlotsTest {
    private static final String A = "https://app.ovis.sh/s/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/";
    private static final String B = "https://app.ovis.sh/s/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/";
    private static final String TAILNET = "https://desk.tail1e211e.ts.net";
    private static final long DAY = 24L * 60 * 60 * 1000;

    private static String address(String id) {
        return "https://push.ovis.sh/v1/push/" + id;
    }

    private static PcSlots again(PcSlots slots) throws JSONException {
        return PcSlots.read(slots.write());
    }

    @Test public void pcsBehindOneOriginKeepAnAddressEach() throws JSONException {
        PcSlots slots = new PcSlots();
        slots.save("keyA", A, address("a"), "t", 5);
        slots.save("keyB", B, address("b"), "t", 6);
        slots = again(slots);
        // A opened again finds its own, so nothing is registered, and each page turns off its own
        assertEquals(address("a"), slots.of("keyA").endpoint);
        assertEquals(address("a"), slots.at(A).endpoint);
        assertEquals(address("b"), slots.at(B).endpoint);
        assertEquals(Collections.singletonList(A), slots.sender(address("a")).pages);
        slots.remove(A);
        assertNull(slots.at(A));
        assertNull(slots.sender(address("a")));
        assertEquals(address("b"), slots.at(B).endpoint);
    }

    @Test public void onePcOpenedByTwoAddressesHasOneSlot() throws JSONException {
        PcSlots slots = new PcSlots();
        slots.save("keyA", TAILNET, address("a"), "t", 5);
        slots.save("keyA", A, slots.of("keyA").endpoint, "t", 9);
        slots = again(slots);
        assertEquals(Arrays.asList(A, TAILNET), slots.sender(address("a")).pages);
        assertEquals(5, slots.of("keyA").at);
        slots.remove(TAILNET);
        assertNull(slots.at(A));
    }

    @Test public void anAlertToAnEarlierAddressStillNamesItsPc() throws JSONException {
        PcSlots slots = new PcSlots();
        for (int i = 0; i < 12; i++) slots.save("keyA", A, address("a" + i), "t", i);
        slots = again(slots);
        assertEquals(address("a11"), slots.of("keyA").endpoint);
        assertEquals(11, slots.of("keyA").at);
        assertEquals(A, slots.sender(address("a10")).pages.get(0));
        assertEquals(A, slots.sender(address("a3")).pages.get(0));
        assertNull(slots.sender(address("a2")));
        assertNull(slots.sender(null));
    }

    @Test public void aPageLeadsToOnePcTheLastItSubscribedFor() throws JSONException {
        PcSlots slots = new PcSlots();
        slots.save("old", TAILNET, address("a"), "t", 5);
        slots.save("old", A, address("a"), "t", 5);
        // another PC answers at the address now
        slots.save("new", TAILNET, address("b"), "t", 6);
        slots = again(slots);
        assertEquals(address("b"), slots.at(TAILNET).endpoint);
        assertEquals(Collections.singletonList(A), slots.sender(address("a")).pages);
        slots.save("new", A, address("b"), "t", 7);
        assertNull(slots.of("old"));
    }

    @Test public void takesOverWhatAnAppFromBeforeKept() throws JSONException {
        JSONObject kept = new JSONObject()
            .put("https://app.ovis.sh", new JSONObject().put("endpoint", address("b")).put("token", "t").put("vapidKey", "keyB"))
            .put(TAILNET, new JSONObject().put("endpoint", address("a")).put("token", "t").put("vapidKey", "keyA"))
            .put("http://half.lan", new JSONObject().put("endpoint", address("x")))
            .put("http://empty.lan", new JSONObject());
        PcSlots slots = again(PcSlots.migrate(kept.toString()));
        assertEquals(address("a"), slots.at(TAILNET).endpoint);
        assertEquals(Collections.singletonList("https://app.ovis.sh"), slots.sender(address("b")).pages);
        assertNull(slots.at("http://half.lan"));
        // the relay PC opened last keeps its address; another one never takes it
        assertEquals(address("b"), slots.of("keyB").endpoint);
        assertNull(slots.of("keyC"));
        assertTrue(slots.of("keyB").renews("https://app.ovis.sh", DAY * 20000));
        assertNull(PcSlots.migrate("{damaged").at(TAILNET));
        assertNull(PcSlots.migrate(null).at(TAILNET));
    }

    @Test public void onePcKeptUnderTwoOriginsBecomesOne() throws JSONException {
        JSONObject kept = new JSONObject()
            .put("https://app.ovis.sh", new JSONObject().put("endpoint", address("r")).put("token", "t").put("vapidKey", "keyA="))
            .put(TAILNET, new JSONObject().put("endpoint", address("d")).put("token", "t").put("vapidKey", "keyA"));
        PcSlots slots = PcSlots.migrate(kept.toString());
        assertSame(slots.sender(address("r")), slots.sender(address("d")));
        assertEquals(2, slots.of("keyA").pages.size());
    }

    @Test public void anAddressIsRegisteredAnewAfterThirtyDays() {
        PcSlots.Slot slot = new PcSlots.Slot("k", address("a"), "t", 100 * DAY, Collections.singletonList(A), Collections.emptyList());
        assertFalse(slot.renews(A, 100 * DAY));
        assertFalse(slot.renews(A, 130 * DAY - 1));
        assertTrue(slot.renews(A, 130 * DAY));
        assertTrue(slot.renews(A, 99 * DAY));
        // a page that never subscribed cannot have its PC drop the old address
        assertFalse(slot.renews(TAILNET, 130 * DAY));
    }

    @Test public void tellsAnAddressOfAReplacedToken() throws JSONException {
        PcSlots slots = new PcSlots();
        assertFalse(slots.stale("t2"));
        slots.save("keyA", A, address("a"), "t1", 1);
        slots.save("keyB", B, address("b"), "t2", 1);
        assertTrue(slots.stale("t2"));
        slots.save("keyA", A, address("a2"), "t2", 2);
        assertFalse(slots.stale("t2"));
    }

    @Test public void aLateAlertTellsWhenItWasSent() {
        assertEquals(1000, OvisMessagingService.sentAt(1000, 5000));
        assertEquals(5000, OvisMessagingService.sentAt(0, 5000));
        assertEquals(5000, OvisMessagingService.sentAt(9000, 5000));
    }
}
