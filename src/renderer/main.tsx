import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import { CaptionOverlay } from "./ui/CaptionOverlay";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);
const isCaptionWindow = window.location.hash === "#/caption";
document.body.dataset.window = isCaptionWindow ? "caption" : "main";

root.render(
  <React.StrictMode>
    {isCaptionWindow ? <CaptionOverlay /> : <App />}
  </React.StrictMode>
);
