import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PageErrorBoundary } from "./PageErrorBoundary";
import { lazyPage } from "../lib/lazyPage";

function Broken(): JSX.Element {
  throw new Error("render bug");
}

function renderInBoundary(page: JSX.Element, resetKey = "/a") {
  return render(
    <MemoryRouter>
      <PageErrorBoundary resetKey={resetKey}>
        <Suspense fallback={<p>loading</p>}>{page}</Suspense>
      </PageErrorBoundary>
    </MemoryRouter>,
  );
}

const chunkError = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module"));

// These tests throw on purpose. React logs the caught errors and jsdom reports
// them as uncaught too; silence both so the test output stays readable.
const swallow = (event: ErrorEvent) => event.preventDefault();

beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  window.addEventListener("error", swallow);
});

afterEach(() => {
  window.removeEventListener("error", swallow);
  vi.restoreAllMocks();
});

describe("PageErrorBoundary", () => {
  it("shows a reload message instead of a blank page when a page throws", () => {
    renderInBoundary(<Broken />);
    expect(screen.getByRole("alert")).toHaveTextContent("This page didn't load");
    expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to home" })).toHaveAttribute("href", "/");
  });

  it("clears the error once the path changes", () => {
    const { rerender } = renderInBoundary(<Broken />, "/a");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    rerender(
      <MemoryRouter>
        <PageErrorBoundary resetKey="/b">
          <p>next page</p>
        </PageErrorBoundary>
      </MemoryRouter>,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("next page")).toBeInTheDocument();
  });
});

describe("lazyPage", () => {
  it("reloads once when a page's code fails to load, instead of showing an error", async () => {
    const reload = vi.fn();
    const Page = lazyPage(chunkError, reload);
    renderInBoundary(<Page />);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(screen.getByText("loading")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the error instead of reloading again within 10 s", async () => {
    sessionStorage.setItem("skillforge:chunk-reload-at", String(Date.now() - 2000));
    const reload = vi.fn();
    const Page = lazyPage(chunkError, reload);
    renderInBoundary(<Page />);
    expect(await screen.findByRole("alert")).toHaveTextContent("This page didn't load");
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not reload while the browser is offline", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const reload = vi.fn();
    const Page = lazyPage(chunkError, reload);
    renderInBoundary(<Page />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it("renders the page normally when its code loads", async () => {
    const Page = lazyPage(() => Promise.resolve({ default: () => <p>catalog</p> }));
    renderInBoundary(<Page />);
    expect(await screen.findByText("catalog")).toBeInTheDocument();
  });
});
