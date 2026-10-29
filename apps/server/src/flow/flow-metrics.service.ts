import { Injectable, Logger } from '@nestjs/common';
import type { FlowAction, FlowKind, FlowStatus } from '@h5design/flow-core';

/**
 * 流转模块指标采集（任务 T30 —— 对应文档 §16.1）。
 *
 * 进程内聚合，无外部依赖（不引入 prom-client，避免给服务端加重）：
 *   - 计数器用「标签拼接键」做 Map，导出时再拆回维度；
 *   - 直方图（耗时）只存 sum / count / max，够算均值与最差情况；
 *   - 进程重启归零是可接受的——长期趋势交给将来接 Prometheus 时的 /metrics 暴露，
 *     当前阶段以「运维可即时查看快照」为首要目标。
 *
 * 严禁在此处做任何 IO；所有方法必须幂等且极快，否则会拖慢热路径（transition）。
 */
@Injectable()
export class FlowMetricsService {
  private readonly logger = new Logger('FlowMetrics');
  private counters = new Map<string, number>();
  private durations = new Map<string, { sum: number; count: number; max: number }>();

  private inc(key: string, n = 1): void {
    this.counters.set(key, (this.counters.get(key) ?? 0) + n);
  }

  /** 流转健康度：flow_transition_total{kind,action,result} */
  incTransition(kind: FlowKind, action: FlowAction, result: 'success' | '409' | '403' | '400'): void {
    this.inc(`transition_total{kind=${kind},action=${action},result=${result}}`);
  }

  /** 性能：flow_transition_duration_ms{kind,action}（记录 sum/count/max） */
  observeDuration(kind: FlowKind, action: FlowAction, ms: number): void {
    const key = `transition_duration_ms{kind=${kind},action=${action}}`;
    const cur = this.durations.get(key) ?? { sum: 0, count: 0, max: 0 };
    cur.sum += ms;
    cur.count += 1;
    cur.max = Math.max(cur.max, ms);
    this.durations.set(key, cur);
  }

  /** SLA 违约：flow_sla_breach_total{kind,status} */
  incSlaBreach(kind: FlowKind, status: FlowStatus): void {
    this.inc(`sla_breach_total{kind=${kind},status=${status}}`);
  }

  /** 通知可靠性：flow_notify_failed_total{bizType} */
  incNotifyFailed(bizType: string): void {
    this.inc(`notify_failed_total{bizType=${bizType}}`);
  }

  /** GC 有效性：flow_orphan_asset_reclaimed_total */
  incOrphanReclaimed(n = 1): void {
    this.inc('orphan_asset_reclaimed_total', n);
  }

  /** 双写一致性：flow_domain_sync_mismatch_total{bizDomain} */
  incDomainMismatch(bizDomain: string): void {
    this.inc(`domain_sync_mismatch_total{bizDomain=${bizDomain}}`);
  }

  /** 辖区覆盖兜底（FS14 常态化）：flow_agent_coverage_escalated_total ——
   *  定时重扫发现工单受理方仍为 AGENT 但该区域已无在册代理商，自动升级 ADMIN 的次数。 */
  incAgentCoverageEscalated(n = 1): void {
    this.inc('agent_coverage_escalated_total', n);
  }

  /** 导出快照（§16.1 七项指标） */
  getSnapshot(): Record<string, unknown> {
    const transitionTotal: Record<string, number> = {};
    const durationMs: Record<string, { avg: number; max: number; count: number }> = {};
    const others: Record<string, number> = {};
    for (const [k, v] of this.counters) {
      if (k.startsWith('transition_total{')) transitionTotal[k] = v;
      else if (k.startsWith('transition_duration_ms{')) {
        // duration 单独在 durations 表，这里跳过
      } else others[k] = v;
    }
    for (const [k, d] of this.durations) {
      durationMs[k] = { avg: d.count ? Math.round(d.sum / d.count) : 0, max: d.max, count: d.count };
    }
    return {
      collectedAt: new Date().toISOString(),
      transitionTotal,
      transitionDurationMs: durationMs,
      slaBreachTotal: pickPrefix(others, 'sla_breach_total'),
      notifyFailedTotal: pickPrefix(others, 'notify_failed_total'),
      orphanAssetReclaimedTotal: others['orphan_asset_reclaimed_total'] ?? 0,
      domainSyncMismatchTotal: pickPrefix(others, 'domain_sync_mismatch_total'),
      agentCoverageEscalatedTotal: others['agent_coverage_escalated_total'] ?? 0,
    };
  }
}

function pickPrefix(src: Record<string, number>, prefix: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k.startsWith(prefix)) out[k] = v;
  }
  return out;
}
