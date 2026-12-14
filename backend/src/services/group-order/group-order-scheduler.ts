/**
 * Restart-safe background scheduler for Group Orders ("Order Together").
 *
 * Sweeps every 5s (plus immediately on server boot) to:
 * - Auto-lock OPEN groups whose deadlineAt has passed (or expire if empty)
 * - Bidirectionally recover AWAITING_PAYMENT groups:
 *   - If all shares are paid (or Order exists), finalize/reconcile Order
 *   - If paymentDeadlineAt passed with unpaid shares, expire and refund paid shares
 * - Retry failed/unrecorded refunds on CANCELLED / EXPIRED groups until recorded
 */
import { runGroupOrderSweep } from "./group-cart.service";

class GroupOrderScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  public start(intervalMs = 5000): void {
    if (this.timer) return;

    // Immediate boot sweep to recover any groups affected by a server restart
    void this.tick();

    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);

    // Don't prevent graceful Node exit in CLI / test contexts
    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async tick(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      await runGroupOrderSweep();
    } catch (err) {
      console.error("[GroupOrderScheduler] sweep error:", err);
    } finally {
      this.isRunning = false;
    }
  }
}

export const groupOrderScheduler = new GroupOrderScheduler();
