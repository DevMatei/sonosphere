const root = document.getElementById("root");
if (root?.dataset.ssr === "guidelines") {
  void import("./guidelines-entry");
} else {
  void import("./main");
}
