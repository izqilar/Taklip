import { Injectable, Logger } from '@nestjs/common';

/**
 * 资格/升级管线指标采集（U7 —— 对应文档 §升级管线-实现复核报告 U7）。
 *
 * 进程内聚合，无外部依赖（不引入 prom-client，与 FlowMetricsService 同口径）：
 *   - 计数器用「标签拼接键」做 Map，导出时保留完整维度；
 *   - 扫描耗时只存 sum / count / max，够算均值与最差情况；
 *   - 进程重启归零是可接受的——当前阶段以「运维可即时查看快照」为首要目标，
 *     长期趋势交给将来接 Prometheus 时的 /metrics 暴露。
 *
 * 严禁在此处做任何 IO；所有方法必须幂等且极快，否则会拖慢定时扫描热路径（scanOnce）。
 */
export type ScanErrorClass = 'db' | 'transition' | 'notify' | 'unknown';

@Injectable()
export class QualificationMetricsService {
  private readonly logger = new Logger('QualificationMetrics');
  private counters = new Map<string, number>();
  private durations = new Map<string, { sum: number; count: number; max: number }>();

  private inc(key: string, n = 1): void {
    this.counters.set(key, (this.counters.get(key) ?? 0) + n);
  }

  /** 扫描计数：qualification_scan_total{result} —— result ∈ scanned|escalated|skipped|error */
  incScan(result: 'scanned' | 'escalated' | 'skipped' | 'error', n = 1): void {
    this.inc(`scan_total{result=${result}}`, n);
  }

  /** 异常分类计数：qualification_scan_error_total{class} —— 修复 U7「异常没指标」 */
  incScanError(klass: ScanErrorClass, n = 1): void {
    this.inc(`scan_error_total{class=${klass}}`, n);
  }

  /** 单次扫描耗时：qualification_scan_duration_ms（sum / count / max） */
  observeScanDuration(ms: number): void {
    const key = 'scan_duration_ms';
    const cur = this.durations.get(key) ?? { sum: 0, count: 0, max: 0 };
    cur.sum += ms;
    cur.count += 1;
    cur.max = Math.max(cur.max, ms);
    this.durations.set(key, cur);
  }

  /** 导出快照（供管理端 GET qualifications/scan-metrics 即时查看） */
  getSnapshot(): Record<string, unknown> {
    const scanTotal: Record<string, number> = {};
    const scanErrorTotal: Record<string, number> = {};
    for (const [k, v] of this.counters) {
      if (k.startsWith('scan_total{')) scanTotal[k] = v;
      else if (k.startsWith('scan_error_total{')) scanErrorTotal[k] = v;
    }
    const d = this.durations.get('scan_duration_ms');
    return {
      collectedAt: new Date().toISOString(),
      scanTotal,
      scanErrorTotal,
      scanDurationMs: d
        ? { avg: d.count ? Math.round(d.sum / d.count) : 0, max: d.max, count: d.count }
        : { avg: 0, max: 0, count: 0 },
    };
  }
}
