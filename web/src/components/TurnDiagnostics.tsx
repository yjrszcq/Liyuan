import { useState } from "react";
import type { TurnDiagnostics as Diagnostics } from "../../../src/stage/turn-diagnostics.ts";
import type { LoreDiagnosticChannel, LoreDiagnosticReason } from "../../../src/stage/lore-diagnostics.ts";
import { t } from "../i18n/index.ts";

const reasons: Record<LoreDiagnosticReason, string> = {
	disabled: "已停用", // i18n-ignore
	constant: "常驻全文", // i18n-ignore
	"card-agents": "卡档案镜像", // i18n-ignore
	"constant-replaced-by-card-agents": "常驻由卡档案接管，本条未镜像", // i18n-ignore
	"keyword-match": "关键词命中", // i18n-ignore
	"activation-limit": "超过关键词激活条数上限", // i18n-ignore
	"no-keys": "无关键词", // i18n-ignore
	"primary-miss": "主关键词未命中", // i18n-ignore
	"secondary-miss": "次关键词未命中", // i18n-ignore
	index: "已列入标题索引", // i18n-ignore
	"index-budget": "超过标题索引预算", // i18n-ignore
	untitled: "无可列标题", // i18n-ignore
};
const channels: Record<LoreDiagnosticChannel, string> = {
	"constant-system": "常驻系统提示词", // i18n-ignore
	"card-agents": "卡档案镜像", // i18n-ignore
	"relevant-full": "相关设定全文", // i18n-ignore
	"relevant-title": "相关设定标题", // i18n-ignore
	"index-title": "设定集索引标题", // i18n-ignore
};

export function TurnDiagnostics({ data }: { data: Diagnostics }) {
	const [open, setOpen] = useState(false);
	const [loreOpen, setLoreOpen] = useState(false);
	const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
	return (
		<details className="turn-diagnostics" onToggle={(event) => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }}>
			<summary>{t("本拍诊断")}</summary>
			{open && <>
				<dl className="turn-diagnostic-metrics">
					<dt>{t("模型")}</dt><dd>{data.provider ? `${data.provider} / ` : ""}{data.model}</dd>
					<dt>{t("请求思考档")}</dt><dd>{data.thinking}</dd>
					<dt>{t("模型调用次数")}</dt><dd>{data.calls}</dd>
					<dt>{t("生成总时长")}</dt><dd>{seconds(data.elapsedMs)}</dd>
					<dt>{t("首段文本等待")}</dt><dd>{data.firstTextMs === undefined ? t("未返回") : seconds(data.firstTextMs)}</dd>
					<dt>{t("收到思考字符")}</dt><dd>{data.thinkingChars}</dd>
					<dt>{t("收到文本字符")}</dt><dd>{data.textChars}</dd>
					<dt>{t("供应商 token 用量")}</dt><dd>{data.usage ? `input ${data.usage.input} · output ${data.usage.output} · cache read ${data.usage.cacheRead} · cache write ${data.usage.cacheWrite}` : t("未返回")}</dd>
				</dl>
				<p>{t("字符数包含本拍工具轮和重试，按 UTF-16 计量，不等于 token。耗时包含网络、排队与工具处理，不能推算精确思考耗时。供应商未提供独立思考 token 明细。")}</p>
				{data.lore.length > 0 && <details onToggle={(event) => { if (event.target === event.currentTarget) setLoreOpen(event.currentTarget.open); }}>
					<summary>{t("世界书注入明细")} · {data.lore.length}</summary>
					{loreOpen && <>
						<p>{t("字数为各通道正文或标题字符数之和，不计公共容器。索引预算独立于关键词激活上限，同一标题出现在多个通道时分别计数。")}</p>
						<div className="lore-diagnostic-scroll"><table>
							<thead><tr><th>{t("条目")}</th><th>{t("本拍形态")}</th><th>{t("字数")}</th><th>{t("原因与来源")}</th></tr></thead>
							<tbody>{data.lore.map((row) => <tr key={row.entryIndex}>
								<td>{row.title || t("无标题")}<small>UID {row.uid} · order {row.order}</small></td>
								<td>{row.mode === "full" ? t("全文注入") : row.mode === "title" ? t("仅标题") : t("未注入")}</td>
								<td>{row.chars}</td>
								<td>{row.reasons.map((reason) => t(reasons[reason])).join(t("、"))}{row.sources.map((source) => <small key={source.channel}>{t(channels[source.channel])} · {source.chars}</small>)}</td>
							</tr>)}</tbody>
						</table></div>
					</>}
				</details>}
			</>}
		</details>
	);
}
