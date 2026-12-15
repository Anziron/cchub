// 智能体的产品标志（用户 12-15 要真实的产品图标）：codex、grok、antigravity 画各家的官方标志，别的种类画通用图标。
// 标志的 SVG 来自 LobeHub 图标集（`@lobehub/icons-static-svg` 1.107.0，许可见下面），改写成 JSX（检查规则不许把 HTML
// 字符串塞进界面）。标志是 OpenAI、xAI、Google 的商标，归各自所有，这里只用来标明是哪家的智能体。
// codex 用单色版的图形配彩色版的渐变（不要彩色版的白色底板：暗色主题里是一块亮白方块），亮暗主题都看得清、和另外两个一样大；
// grok 只有单色版，跟文字颜色走；antigravity 用彩色版。同一页会画好几个，渐变、遮罩、滤镜的 id 用 useId 各取各的。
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

const CODEX = "M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z";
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

function Codex({ size }: Props) {
  const id = useSvgId();
  return (
    <svg className="agent-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="0" y2="24">
          <stop stopColor="#B1A7FF" />
          <stop offset=".5" stopColor="#7A9DFF" />
          <stop offset="1" stopColor="#3941FF" />
        </linearGradient>
      </defs>
      <path d={CODEX} fill={`url(#${id})`} fillRule="evenodd" clipRule="evenodd" />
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
      return <Codex size={size} />;
    case "grok":
      return <Grok size={size} />;
    case "antigravity":
      return <Antigravity size={size} />;
    default:
      return <Icon name="term" size={size} className="agent-icon generic" />;
  }
}
