/**
 * fin-agent-skill — 金融分析 Skill 主入口
 *
 * 工作流：
 *   daily:  市场扫描 → 板块轮动 → 热门标的筛选 → 多信号融合 → 一致性校验 → 经验学习 → 输出报告
 *   weekly: 回顾命中率 → 提炼经验 → 调整权重 → 输出周报
 *   analyze: 单标的深度分析
 *
 * 通过标准 MCP SDK 调用 fin-agent-mcp-server 的 Tools
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "url";
import path from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── MCP 客户端配置 ────────────────────────────────────────

function getProjectRoot(): string {
  return path.resolve(__dirname, "..", "..", "..");
}

let mcpClient: Client | null = null;
let mcpTransport: StdioClientTransport | null = null;

async function getMCPClient(): Promise<Client> {
  if (mcpClient) return mcpClient;

  const root = getProjectRoot();
  mcpTransport = new StdioClientTransport({
    command: "node",
    args: [path.join(root, "src", "mcp-server", "dist", "index.js")],
    env: process.env as Record<string, string>,
    stderr: "pipe",
  });

  mcpClient = new Client(
    { name: "fin-agent-skill", version: "1.0.0" },
    { capabilities: {} }
  );

  await mcpClient.connect(mcpTransport);
  console.error("[skill] 已连接 fin-agent-mcp-server");
  return mcpClient;
}

async function disconnectMCP(): Promise<void> {
  if (mcpClient) {
    try { await mcpClient.close(); } catch {}
    mcpClient = null;
    mcpTransport = null;
  }
}

// ── 类型定义 ──────────────────────────────────────────────

interface DailyReport {
  date: string;
  market_snapshot: any;
  sector_rotation: any;
  top_picks: Array<{
    symbol: string;
    name: string;
    fusion_result: any;
    consistency: any;
  }>;
  experience_updates: any;
  summary: string;
}

// ── MCP Tool 调用 ─────────────────────────────────────────

async function callMCPTool(toolName: string, args: any): Promise<any> {
  try {
    const client = await getMCPClient();
    const result = await client.callTool({ name: toolName, arguments: args });

    // 解析 MCP 返回格式
    if (result?.content && Array.isArray(result.content)) {
      const texts = result.content
        .filter((c: any) => c.type === "text" && c.text != null)
        .map((c: any) => c.text);
      if (texts.length === 1) {
        try { return JSON.parse(texts[0]); } catch { return texts[0]; }
      }
      if (texts.length > 1) {
        return texts.map((t: string) => { try { return JSON.parse(t); } catch { return t; } });
      }
    }
    return result;
  } catch (err: any) {
    console.error(`  [MCP] ${toolName} 调用失败: ${err.message}`);
    return null;
  }
}

// ── 主流程 ────────────────────────────────────────────────

async function daily(): Promise<void> {
  console.log("═══════════════════════════════════════════");
  console.log("  金融分析 Agent — 每日报告");
  console.log(`  ${new Date().toISOString().split("T")[0]}`);
  console.log("═══════════════════════════════════════════\n");

  // ── Step 1: 市场快照 ──────────────────────────────────
  console.log("📊 Step 1: 获取市场快照...");
  const marketSnapshot = await callMCPTool("market_snapshot", {
    indices: ["^IXIC", "^GSPC", "^DJI", "VIX"],
    include_sectors: true,
  });
  console.log(`  纳斯达克: ${marketSnapshot?.indices?.regularMarketPrice?.raw || "N/A"}`);
  console.log(`  标普500: ${marketSnapshot?.indices?.regularMarketPrice?.raw || "N/A"}`);

  // ── Step 2: 板块轮动 ──────────────────────────────────
  console.log("\n🔄 Step 2: 板块轮动分析...");
  const sectorRotation = await callMCPTool("sector_rotation", {
    benchmark: "^GSPC",
    lookback_days: 20,
  });
  if (sectorRotation?.top_sectors) {
    console.log("  强势板块 Top3:");
    for (const s of sectorRotation.top_sectors) {
      console.log(`    ${s.name}(${s.ticker}): RS=${s.relative_strength.toFixed(2)}, ${s.change_pct_5d > 0 ? "+" : ""}${(s.change_pct_5d * 100).toFixed(1)}%`);
    }
  }

  // ── Step 3: 筛选热门标的 ──────────────────────────────
  console.log("\n🎯 Step 3: 筛选热门标的...");
  const topSectorTickers = getTopSectorTickers(sectorRotation);
  const topPicks: DailyReport["top_picks"] = [];

  for (const ticker of topSectorTickers.slice(0, 5)) {
    console.log(`  分析 ${ticker}...`);

    const fusion = await callMCPTool("signal_fusion", {
      symbol: ticker,
      timeframe: "1m",
    });

    const consistency = await callMCPTool("consistency_check", {
      symbol: ticker,
      current_direction: fusion?.direction || "neutral",
      current_confidence: fusion?.confidence || 50,
    });

    topPicks.push({
      symbol: ticker,
      name: ticker,
      fusion_result: fusion,
      consistency,
    });

    console.log(`    方向: ${fusion?.direction || "N/A"}, 置信度: ${fusion?.confidence || 0}%, 一致性: ${consistency?.consistency_score || 0}/100`);
  }

  // ── Step 4: 经验学习 ──────────────────────────────────
  console.log("\n🧠 Step 4: 经验学习...");
  const experience = await callMCPTool("experience_summary", { days: 7 });
  if (experience?.summary) {
    console.log(`  ${experience.summary}`);
  }

  // ── Step 5: 生成报告 ──────────────────────────────────
  console.log("\n📝 Step 5: 生成分析报告...");
  const report = generateReport({
    date: new Date().toISOString().split("T")[0],
    market_snapshot: marketSnapshot,
    sector_rotation: sectorRotation,
    top_picks: topPicks,
    experience_updates: experience,
    summary: "",
  });

  console.log("\n" + report);
}

async function weekly(): Promise<void> {
  console.log("═══════════════════════════════════════════");
  console.log("  金融分析 Agent — 周度总结");
  console.log("═══════════════════════════════════════════\n");

  const experience = await callMCPTool("experience_summary", { days: 7 });
  if (experience?.summary) {
    console.log(experience.summary);
  }

  const rules = await callMCPTool("rule_manage", { action: "list" });
  if (rules?.rules) {
    console.log(`\n活跃规则: ${rules.rules.length} 条`);
    for (const r of rules.rules.slice(0, 10)) {
      const total = r.hit_count + r.miss_count;
      const rate = total > 0 ? Math.round((r.hit_count / total) * 100) : "?";
      console.log(`  · ${r.rule} (置信度${(r.confidence * 100).toFixed(0)}%, 验证${rate}%)`);
    }
  }
}

async function analyze(symbol: string): Promise<void> {
  console.log(`\n🔍 深度分析: ${symbol}\n`);

  const fusion = await callMCPTool("signal_fusion", {
    symbol,
    timeframe: "1m",
  });

  const techLevels = await callMCPTool("technical_levels", { ticker: symbol });

  const consistency = await callMCPTool("consistency_check", {
    symbol,
    current_direction: fusion?.direction || "neutral",
    current_confidence: fusion?.confidence || 50,
  });

  console.log("═══ 融合结果 ═══");
  console.log(`方向: ${fusion?.direction}`);
  console.log(`置信度: ${fusion?.confidence}%`);
  console.log(`加权分数: ${fusion?.weighted_score}`);

  if (fusion?.action_plan) {
    console.log("\n═══ 操作计划 ═══");
    console.log(`入场价: ${fusion.action_plan.entry_price}`);
    console.log(`目标价: ${fusion.action_plan.target_price}`);
    console.log(`止损价: ${fusion.action_plan.stop_loss}`);
    console.log(`建议仓位: ${fusion.action_plan.position_size_pct}%`);
    console.log(`风险收益比: ${fusion.action_plan.risk_reward_ratio}`);
  }

  if (techLevels?.key_levels) {
    console.log("\n═══ 关键价位 ═══");
    for (const level of techLevels.key_levels) {
      console.log(`  ${level.type === "support" ? "支撑" : "阻力"} ${level.price} (${level.strength}) - ${level.reason}`);
    }
  }

  if (techLevels?.action_points) {
    console.log("\n═══ 操作点 ═══");
    for (const point of techLevels.action_points) {
      console.log(`  ${point.action.toUpperCase()} @ ${point.price} (置信度${point.confidence}%) - ${point.reason}`);
    }
  }

  console.log("\n═══ 一致性 ═══");
  console.log(`一致性评分: ${consistency?.consistency_score}/100`);
  if (consistency?.issues?.length) {
    console.log("问题:");
    for (const issue of consistency.issues) {
      console.log(`  ⚠️ ${issue}`);
    }
  }
}

// ── 报告生成（纯模板，不依赖 LLM）────────────────────────

function generateReport(data: DailyReport): string {
  const parts: string[] = [];

  parts.push(`📊 ${data.date} 每日分析报告`);
  parts.push("═".repeat(50));

  // 市场概况
  if (data.market_snapshot?.indices) {
    parts.push("\n【市场概况】");
    const idx = data.market_snapshot.indices;
    if (idx.regularMarketPrice?.raw) {
      parts.push(`  标普500: ${idx.regularMarketPrice.raw}`);
    }
  }

  // 板块轮动
  if (data.sector_rotation?.top_sectors) {
    parts.push("\n【强势板块】");
    for (const s of data.sector_rotation.top_sectors.slice(0, 3)) {
      parts.push(`  ${s.name}(${s.ticker}): RS=${s.relative_strength?.toFixed(2) || "N/A"}`);
    }
  }

  // 热门标的
  if (data.top_picks.length > 0) {
    parts.push("\n【推荐关注】");
    for (const p of data.top_picks) {
      const dir = p.fusion_result?.direction || "N/A";
      const conf = p.fusion_result?.confidence || 0;
      const cons = p.consistency?.consistency_score || 0;
      parts.push(`  ${p.symbol}: ${dir}(${conf}%) 一致性${cons}/100`);

      if (p.fusion_result?.action_plan) {
        const ap = p.fusion_result.action_plan;
        parts.push(`    入场${ap.entry_price} 目标${ap.target_price} 止损${ap.stop_loss} 仓位${ap.position_size_pct}%`);
      }
    }
  }

  // 经验洞察
  if (data.experience_updates?.summary) {
    parts.push(`\n【经验回顾】\n  ${data.experience_updates.summary}`);
  }

  return parts.join("\n");
}

// ── 辅助函数 ──────────────────────────────────────────────

function getTopSectorTickers(sectorRotation: any): string[] {
  if (!sectorRotation?.top_sectors) {
    return ["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "TSLA"];
  }

  const sectorStocks: Record<string, string[]> = {
    XLK: ["AAPL", "MSFT", "NVDA", "AVGO", "AMD"],
    XLF: ["JPM", "BAC", "GS", "MS"],
    XLE: ["XOM", "CVX", "COP"],
    XLV: ["UNH", "JNJ", "PFE", "LLY"],
    XLY: ["AMZN", "TSLA", "HD", "NKE"],
    XLI: ["CAT", "HON", "UNP", "GE"],
    XLP: ["PG", "KO", "PEP", "WMT"],
    XLU: ["NEE", "DUK", "SO"],
    XLB: ["LIN", "APD", "SHW"],
    XLRE: ["AMT", "PLD", "CCI"],
    XLC: ["META", "GOOGL", "DIS", "NFLX"],
  };

  const tickers: string[] = [];
  for (const sector of sectorRotation.top_sectors) {
    const stocks = sectorStocks[sector.ticker] || [];
    tickers.push(...stocks.slice(0, 2));
  }
  return tickers.slice(0, 8);
}

// ── CLI 入口 ──────────────────────────────────────────────

async function main() {
  const command = process.argv[2];
  const arg = process.argv[3];

  try {
    switch (command) {
      case "daily":
        await daily();
        break;
      case "weekly":
        await weekly();
        break;
      case "analyze":
        if (!arg) {
          console.error("用法: fin-agent analyze <TICKER>");
          process.exit(1);
        }
        await analyze(arg);
        break;
      default:
        console.log("用法: fin-agent <daily|weekly|analyze>");
        console.log("  daily   — 每日分析报告");
        console.log("  weekly  — 周度总结");
        console.log("  analyze — 个股深度分析");
    }
  } finally {
    await disconnectMCP();
  }
}

main().catch((err) => {
  console.error("执行失败:", err);
  process.exit(1);
});
