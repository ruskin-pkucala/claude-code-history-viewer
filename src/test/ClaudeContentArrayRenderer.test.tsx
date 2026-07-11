import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { ClaudeContentArrayRenderer } from "@/components/contentRenderer/ClaudeContentArrayRenderer";
import { ExpandKeyProvider } from "@/contexts/CaptureExpandContext";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
  initReactI18next: {
    type: "3rdParty",
    init: () => {},
  },
}));

describe("ClaudeContentArrayRenderer - Markdown Rendering", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should render text content", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer
        content={[{ type: "text", text: "Hello world" }]}
      />
    );

    expect(container.textContent).toContain("Hello world");
  });

  it("should render markdown table as <table> element", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer
        content={[
          {
            type: "text",
            text: "| Header 1 | Header 2 |\n|----------|----------|\n| Cell 1   | Cell 2   |",
          },
        ]}
      />
    );

    expect(container.querySelector("table")).toBeTruthy();
    expect(container.querySelectorAll("th").length).toBe(2);
    expect(container.querySelectorAll("td").length).toBe(2);
  });

  it("should render inline formatting (bold, italic)", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer
        content={[{ type: "text", text: "**bold** and *italic*" }]}
      />
    );

    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelector("em")?.textContent).toBe("italic");
  });

  it("should render GFM extensions (strikethrough)", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer
        content={[{ type: "text", text: "~~deleted~~ text" }]}
      />
    );

    expect(container.querySelector("del")?.textContent).toBe("deleted");
  });

  it("should render code blocks and lists", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer
        content={[
          {
            type: "text",
            text: "```js\nconst x = 1;\n```\n\n- item 1\n- item 2\n- item 3",
          },
        ]}
      />
    );

    expect(container.querySelector("code")).toBeTruthy();
    expect(container.querySelectorAll("li").length).toBeGreaterThanOrEqual(3);
  });

  it("should use HighlightedText instead of Markdown when searchQuery is provided", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer
        content={[{ type: "text", text: "**bold** and *italic* text" }]}
        searchQuery="bold"
      />
    );

    // Search mode: should NOT render markdown elements
    expect(container.querySelector("strong")).toBeNull();
    expect(container.querySelector("em")).toBeNull();
    // Should contain the raw text with search term
    expect(container.textContent).toContain("bold");
  });

  it("should hide text when skipText is true", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer
        content={[{ type: "text", text: "Hidden" }]}
        skipText={true}
      />
    );

    expect(container.textContent).not.toContain("Hidden");
  });

  it("skipText=true hides ALL text blocks when there are multiple", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer
        content={[
          { type: "text", text: "First text" },
          { type: "text", text: "Second text" },
        ]}
        skipText={true}
      />
    );

    expect(container.textContent).not.toContain("First text");
    expect(container.textContent).not.toContain("Second text");
  });

  it("skipFirstText=true hides only the first text block, keeps the rest", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer
        content={[
          { type: "text", text: "First text" },
          { type: "text", text: "Second text" },
        ]}
        skipFirstText={true}
      />
    );

    // 第一个 text 被 MessageContentDisplay 渲染过,这里跳过避免重复
    expect(container.textContent).not.toContain("First text");
    // 第二个 text 必须保留(如 IDE 注入后的真实用户输入)
    expect(container.textContent).toContain("Second text");
  });

  it("skipFirstText=true hides the single text block", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer
        content={[{ type: "text", text: "Only text" }]}
        skipFirstText={true}
      />
    );

    expect(container.textContent).not.toContain("Only text");
  });

  it("renders all text blocks when neither skipText nor skipFirstText is set", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer
        content={[
          { type: "text", text: "First text" },
          { type: "text", text: "Second text" },
        ]}
      />
    );

    expect(container.textContent).toContain("First text");
    expect(container.textContent).toContain("Second text");
  });

  it("should return null for empty content array", () => {
    const { container } = render(
      <ClaudeContentArrayRenderer content={[]} />
    );

    expect(container.firstChild).toBeNull();
  });

  it("renders advisor_tool_result content instead of the unknown-type fallback (#380)", () => {
    const { container } = render(
      <ExpandKeyProvider value="test-message">
        <ClaudeContentArrayRenderer
          content={[
            {
              type: "advisor_tool_result",
              tool_use_id: "srvtoolu_01R8NvQ",
              content: { type: "advisor_result", text: "Heed my advice." },
            },
          ]}
        />
      </ExpandKeyProvider>
    );

    expect(container.textContent).toContain("Heed my advice.");
    // The generic "unknown content type" fallback must NOT fire for advisor results.
    expect(container.textContent).not.toContain("unknownContentType");
  });

  it("renders an advisor error block", () => {
    const { container } = render(
      <ExpandKeyProvider value="test-message">
        <ClaudeContentArrayRenderer
          content={[
            {
              type: "advisor_tool_result",
              tool_use_id: "srvtoolu_err",
              content: {
                type: "advisor_tool_result_error",
                error_code: "unavailable",
              },
            },
          ]}
        />
      </ExpandKeyProvider>
    );

    expect(container.textContent).toContain("advisorToolResultRenderer.error");
    expect(container.textContent).not.toContain("unknownContentType");
  });
});
