import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import "../../core/client/base.css";
import "./styles.css";
import { App } from "./App.tsx";
import { PrintGuide } from "./components/GuideView.tsx";

// /?print=<guide id> shows just that study guide, for printing or saving as PDF.
const printId = new URLSearchParams(location.search).get("print");

createRoot(document.getElementById("root")!).render(<StrictMode>{printId ? <PrintGuide id={printId} /> : <App />}</StrictMode>);
