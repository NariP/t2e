import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { PetWindow } from "./features/desktop-addons/Pet";
import "./shell.css";
import "./components/shell/workspaces.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root.");
createRoot(root).render(
  <StrictMode>
    {new URLSearchParams(window.location.search).get("pet") === "1" ? <PetWindow /> : <App />}
  </StrictMode>,
);
