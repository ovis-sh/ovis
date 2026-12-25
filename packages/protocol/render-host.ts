/**
 * The render host: the page an agent wrote (a report, a chart) is drawn in a frame of this page, under its own policy,
 * never the app's. The app posts the page to it (apps/web/src/components/RelayRenderedPage.tsx, next/client/box/page.tsx).
 * app.ovis.sh serves it at each PC's `/s/<id>/~render` (scripts/shell-build.ts); its document and its policy are those a
 * PC has for the new screens (next/protocol/page.ts).
 */
/** That address as a Pages path (`_redirects`, `_headers`). */
export const RENDER_PATH = "/s/:id/~render";
