import React, { StrictMode, Component, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    console.error("ErrorBoundary caught an error:", error);
  }

  handleReload = () => {
    window.location.reload();
  };

  render() {


    return (this as any).props.children;
  }
}

const rootEl = document.getElementById("root");
if (rootEl) {
  try {
    createRoot(rootEl).render(
      <StrictMode>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </StrictMode>
    );
    rootEl.setAttribute("data-mounted", "true");
  } catch (err: any) {
    console.error("Failed to mount Bingo el Chamo:", err);
    const showBootError = (window as any).__CHAMO_SHOW_BOOT_ERROR__;
    if (typeof showBootError === "function") {
      showBootError(err?.message || String(err));
    }
  }
}
