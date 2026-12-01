import { hydrateRoot } from "react-dom/client";
import GuidelinesDocument from "./pages/guidelines-document";

const root = document.getElementById("root");
if (root?.dataset.ssr === "guidelines") {
  hydrateRoot(root, <GuidelinesDocument />);
}
