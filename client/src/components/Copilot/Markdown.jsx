import { Children, memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import CodeBlock from "./CodeBlock.jsx";

const REMARK = [remarkGfm];
const COMPONENTS = {
  pre({ children }) {
    const child = Children.toArray(children)[0];
    const props = child?.props ?? {};
    const lang = /language-([\w+-]+)/.exec(props.className ?? "")?.[1] ?? "";
    const code = String(props.children ?? "").replace(/\n$/, "");
    return <CodeBlock code={code} lang={lang} />;
  },
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>
  ),
  table: ({ children }) => <div className="md-table"><table>{children}</table></div>,
};

function Markdown({ content }) {
  return <ReactMarkdown remarkPlugins={REMARK} components={COMPONENTS}>{content}</ReactMarkdown>;
}
export default memo(Markdown);
