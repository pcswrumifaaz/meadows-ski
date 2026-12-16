const params = new URLSearchParams(location.search);
if (params.get("engine") === "babylon") {
  await import("./babylon/main.js");
} else {
  await import("./main.js");
}
