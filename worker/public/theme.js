// Applies a saved light/dark choice before the page paints (an inline script would break the CSP).
try {
  const t = localStorage.getItem("qi-theme");
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
} catch {}
