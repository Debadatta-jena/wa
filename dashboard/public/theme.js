// Runs before the page paints: applies the saved day/night choice, or the OS
// preference when nothing was saved. Kept as an external file so the nonce-based
// CSP on app pages does not need to whitelist an inline script.
(function () {
  try {
    var stored = localStorage.getItem("theme");
    var dark = stored ? stored === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  } catch (error) {
    // localStorage can be blocked (privacy mode); the CSS default is light.
  }
})();
