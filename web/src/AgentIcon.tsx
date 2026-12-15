// 智能体的产品标志（用户 12-15 要真实的产品图标）：codex、grok、antigravity 画各家的官方标志，别的种类画通用图标。
// 标志的 SVG 来自 LobeHub 图标集（`@lobehub/icons-static-svg` 1.107.0，许可见下面），改写成 JSX（检查规则不许把 HTML
// 字符串塞进界面）。标志是 OpenAI、xAI、Google 的商标，归各自所有，这里只用来标明是哪家的智能体。
// codex 画 ChatGPT 的标志（OpenAI 的花结；用户 12-15 晚要的，codex 用的是 ChatGPT 账号），和 grok 一样只有单色版、跟文字颜色走；
// antigravity 用彩色版，同一页会画好几个，遮罩、滤镜的 id 用 useId 各取各的。
/*! 下面三个标志的路径来自 lobe-icons（https://github.com/lobehub/lobe-icons）：

MIT License

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import { useId } from "react";
import { agentBrand } from "./agents.ts";
import { Icon } from "./Icon.tsx";

const CHATGPT = "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z";
const GROK = "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815";
const ARCH = "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z";

/**
 * 反重力彩色版：拱形遮罩里叠 11 块模糊的色块（路径、颜色、模糊半径、滤镜范围的 x、y、宽、高）。原文件每个滤镜前两步是
 * Figma 导出的空操作（透明填充再混合回原图），只留模糊；两块一样的绿色也照原样留着（叠两次更浓）。
 */
const BLOBS: [string, string, number, number, number, number, number][] = [
  ["M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z", "#FFE432", 1.117, -3.288, -11.917, 19.838, 17.587],
  ["M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z", "#FC413D", 5.4, 4.251, -13.493, 38.9, 38.565],
  ["M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z", "#00B95C", 4.591, -21.889, -10.592, 40.955, 36.517],
  ["M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z", "#00B95C", 4.591, -21.889, -10.592, 40.955, 36.517],
  ["M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z", "#00B95C", 4.591, -19.099, -10.278, 36.632, 36.595],
  ["M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z", "#3186FF", 4.363, 0.981, 8.758, 33.533, 34.087],
  ["M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z", "#FBBC04", 3.954, -6.143, -21.659, 35.978, 35.276],
  ["M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z", "#3186FF", 3.531, -11.96, -0.46, 45.114, 46.523],
  ["M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z", "#749BFF", 3.159, 10.485, 0.58, 25.094, 24.054],
  ["M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z", "#FC413D", 2.669, 5.833, -12.467, 33.508, 30.007],
  ["M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z", "#FFEE48", 3.303, -8.355, -8.876, 22.194, 26.151],
];

/** SVG 里的 id：useId 带的符号去掉，`url(#…)` 里不出岔子。 */
const useSvgId = (): string => `ag${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

type Props = { size: number };

function ChatGpt({ size }: Props) {
  return (
    <svg className="agent-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={CHATGPT} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}

function Grok({ size }: Props) {
  return (
    <svg className="agent-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={GROK} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}

function Antigravity({ size }: Props) {
  const id = useSvgId();
  return (
    <svg className="agent-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <mask id={`${id}m`} maskUnits="userSpaceOnUse" x="0" y="1" width="24" height="23">
          <path d={ARCH} fill="#fff" />
        </mask>
        {BLOBS.map(([, , blur, x, y, w, h], i) => (
          <filter key={i} id={`${id}f${i}`} filterUnits="userSpaceOnUse" x={x} y={y} width={w} height={h} colorInterpolationFilters="sRGB">
            <feGaussianBlur stdDeviation={blur} />
          </filter>
        ))}
      </defs>
      <g mask={`url(#${id}m)`}>
        {BLOBS.map(([d, fill], i) => <path key={i} d={d} fill={fill} filter={`url(#${id}f${i})`} />)}
      </g>
    </svg>
  );
}

/** 一个智能体的标志：`kind` 是种类或 `<设备>/<种类>`；没有产品标志的种类画通用的命令行图标。 */
export function AgentIcon({ kind, size = 16 }: { kind: string; size?: number }) {
  switch (agentBrand(kind)) {
    case "codex":
      return <ChatGpt size={size} />;
    case "grok":
      return <Grok size={size} />;
    case "antigravity":
      return <Antigravity size={size} />;
    default:
      return <Icon name="term" size={size} className="agent-icon generic" />;
  }
}
