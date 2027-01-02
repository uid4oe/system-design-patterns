(function () {
  var STORAGE_KEY = "sysdesign-theme";
  var LIGHT_META = "#faf9f7";
  var DARK_META = "#070709";
  var theme = "light";

  function prefersDark() {
    try {
      return Boolean(
        window.matchMedia &&
          window.matchMedia("(prefers-color-scheme: dark)").matches,
      );
    } catch {
      return false;
    }
  }

  try {
    var stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "dark" || stored === "light") {
      theme = stored;
    } else if (prefersDark()) {
      theme = "dark";
    }
  } catch {
    if (prefersDark()) {
      theme = "dark";
    }
  }

  var root = document.documentElement;
  root.setAttribute("data-theme", theme);
  root.classList.toggle("dark", theme === "dark");
  root.style.colorScheme = theme;

  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", theme === "dark" ? DARK_META : LIGHT_META);
  }
})();
