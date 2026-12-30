/** Mount the client only after locating the application root. */
import { render } from "solid-js/web";
import { App } from "@/app";
import "@/app/styles.css";

const root = document.getElementById("app");
if (!root) throw new Error("Missing application root");
render(() => <App />, root);
