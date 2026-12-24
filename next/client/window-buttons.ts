/**
 * An app of an iPad's home screen that stands in a window has the buttons of that window over its top left corner, since
 * iPadOS 26, and nothing tells the page. It is one when it is narrower than the screen; that Safari knows anchors tells
 * the version. The buttons keep their size at any zoom of the page.
 */
const view = window.visualViewport, alone = matchMedia("(display-mode: standalone)");
if (view && CSS.supports("anchor-name: --a")) {
  const fit = (): void => {
    const upright = screen.orientation?.type.startsWith("portrait") ?? innerHeight > innerWidth, across = (upright ? Math.min : Math.max)(screen.width, screen.height);
    const inWindow = alone.matches && view.width * view.scale < across - Math.max(1, view.scale) - 1;
    if (inWindow) document.documentElement.style.setProperty("--top", `${Math.ceil(36 / view.scale)}px`); else document.documentElement.style.removeProperty("--top");
  };
  view.addEventListener("resize", fit);
  fit();
}
export {};
