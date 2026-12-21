import type { ReactNode } from "react";

function inlineMarkup(line: string): ReactNode[] {
  const tokens = line.split(/(!\[[^\]]*\]\((?:https?:\/\/|data:image\/)[^)]+\)|`[^`]+`|\*\*[^*]+\*\*)/g).filter(Boolean);
  return tokens.map((token, index) => {
    const image = token.match(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+|data:image\/[^)]+)\)$/);
    if (image) return <img key={index} className="generated-image" src={image[2]} alt={image[1] || "صورة مولدة"} loading="lazy" />;
    if (token.startsWith("`") && token.endsWith("`")) return <code key={index}>{token.slice(1, -1)}</code>;
    if (token.startsWith("**") && token.endsWith("**")) return <strong key={index}>{token.slice(2, -2)}</strong>;
    return <span key={index}>{token}</span>;
  });
}

export function MarkdownMessage({ content }: { content: string }) {
  const lines = content.split("\n");
  const output: ReactNode[] = [];
  let codeLines: string[] = [];
  let inCode = false;

  const flushCode = () => {
    if (codeLines.length > 0) {
      output.push(<pre key={`code-${output.length}`}><code>{codeLines.join("\n")}</code></pre>);
      codeLines = [];
    }
  };

  lines.forEach((line, index) => {
    if (line.trim().startsWith("```")) {
      if (inCode) flushCode();
      inCode = !inCode;
      return;
    }
    if (inCode) {
      codeLines.push(line);
      return;
    }
    if (!line.trim()) {
      output.push(<div className="md-spacer" key={`space-${index}`} />);
    } else if (/^#{1,3}\s/.test(line)) {
      const level = line.match(/^#+/)?.[0].length ?? 2;
      const Heading = level === 1 ? "h3" : "h4";
      output.push(<Heading key={index}>{inlineMarkup(line.replace(/^#{1,3}\s/, ""))}</Heading>);
    } else if (/^[-*]\s/.test(line)) {
      output.push(<div className="md-list-item" key={index}>• {inlineMarkup(line.replace(/^[-*]\s/, ""))}</div>);
    } else if (line.includes("|") && line.trim().startsWith("|")) {
      output.push(<div className="md-table-row" key={index}>{line.split("|").filter(Boolean).map((cell, cellIndex) => <span key={cellIndex}>{inlineMarkup(cell.trim())}</span>)}</div>);
    } else {
      output.push(<p key={index}>{inlineMarkup(line)}</p>);
    }
  });
  if (inCode) flushCode();
  return <div className="markdown-content">{output}</div>;
}
