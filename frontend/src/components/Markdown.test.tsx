import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { Markdown } from "./Markdown";

describe("Markdown", () => {
  it("renders bold text without leaving ** markers visible", () => {
    const { container } = render(<Markdown text="This is **important** to know." />);
    expect(container.querySelector("strong")?.textContent).toBe("important");
    expect(container.textContent).not.toContain("**");
  });

  it("renders italic text without leaving * markers visible", () => {
    const { container } = render(<Markdown text="This is *emphasized* text." />);
    expect(container.querySelector("em")?.textContent).toBe("emphasized");
    expect(container.textContent).not.toMatch(/(?<!\w)\*(?!\*)/);
  });

  it("renders a bullet list as an actual <ul>, not literal asterisks", () => {
    const { container } = render(<Markdown text={"* First point\n* Second point"} />);
    const items = container.querySelectorAll("li");
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toBe("First point");
    expect(items[1].textContent).toBe("Second point");
  });

  it("renders a markdown heading as styled text, not a literal ### prefix", () => {
    const { container } = render(<Markdown text={"### Why This Matters"} />);
    expect(container.textContent).toBe("Why This Matters");
    expect(container.textContent).not.toContain("#");
  });

  it("renders a horizontal rule line as an <hr>, not literal dashes", () => {
    const { container } = render(<Markdown text={"Some text\n\n---\n\nMore text"} />);
    expect(container.querySelector("hr")).not.toBeNull();
    expect(container.textContent).not.toContain("---");
  });

  it("renders inline code without visible backticks, keeping asterisks inside it literal", () => {
    const { container } = render(<Markdown text={"JSX compiles to `React.createElement` and `a*b*c` stays as is."} />);
    const codes = container.querySelectorAll("code");
    expect(codes).toHaveLength(2);
    expect(codes[0].textContent).toBe("React.createElement");
    expect(codes[1].textContent).toBe("a*b*c");
    expect(container.textContent).not.toContain("`");
    expect(container.querySelector("em")).toBeNull();
  });

  it("renders inline code inside bold text as code, without visible backticks", () => {
    const { container } = render(<Markdown text={"* **`useState` (Managing State):** holds data between renders."} />);
    const strong = container.querySelector("strong");
    expect(strong?.querySelector("code")?.textContent).toBe("useState");
    expect(strong?.textContent).toBe("useState (Managing State):");
    expect(container.textContent).not.toContain("`");
  });

  it("renders a numbered list as an <ol>", () => {
    const { container } = render(<Markdown text={"1. Install the package\n2. Import it\n3) Use it"} />);
    expect(container.querySelector("ol")).not.toBeNull();
    const items = container.querySelectorAll("li");
    expect(Array.from(items).map((li) => li.textContent)).toEqual(["Install the package", "Import it", "Use it"]);
  });

  it("renders plain paragraphs unchanged when there's no markdown", () => {
    const { container } = render(<Markdown text="Just a normal sentence." />);
    expect(container.textContent).toBe("Just a normal sentence.");
  });
});
