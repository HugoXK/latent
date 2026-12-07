/* Runs in <head>, before the stylesheet and before first paint, so a stored
   theme or language is applied without a flash. `script-src 'self'` forbids an
   inline copy of this; it is served as `/assets/boot.js`. Nothing here touches
   the network or the DOM beyond the root element's attributes. */
(function boot() {
  var root = document.documentElement;
  var theme = "system";
  var lang = "en";
  try {
    var storedTheme = localStorage.getItem("latent.theme");
    if (storedTheme === "light" || storedTheme === "dark" || storedTheme === "system") {
      theme = storedTheme;
    }
    var storedLang = localStorage.getItem("latent.lang");
    if (storedLang === "en" || storedLang === "zh") {
      lang = storedLang;
    } else {
      var preferred = String(navigator.language || "").toLowerCase();
      if (preferred.indexOf("zh") === 0) lang = "zh";
    }
  } catch (error) {
    /* A browser with storage disabled gets the defaults, not a broken page. */
  }
  root.dataset.theme = theme;
  root.dataset.locale = lang;
  root.lang = lang === "zh" ? "zh-Hans" : "en";
})();
