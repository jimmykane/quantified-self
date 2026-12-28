import { DatePipe, TitleCasePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { demoActions, demoProfiles, type DemoAccount, type DemoAction, type DemoRow } from '@shared/admin-demo';
import { AdminService } from '../../../services/admin.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { openDemoDialog } from './demo-dialog.component';

const dayMs = 86400000;

export function demoOptions(demo: DemoAccount, now: number): DemoAction[] {
  if (demo.state === 'queued' || demo.state === 'writing') return [];

  if (demo.state === 'failed' && demo.action === 'remove') return ['retry'];

  if (demo.state === 'expired' || demo.expires <= now) return demo.verified ? ['extend', 'remove'] : ['extend'];

  if (demo.state === 'failed') return ['retry', 'expire'];
  const actions: DemoAction[] = ['verify', 'extend', 'expire', 'reset', 'remove'];

  if (demo.through + dayMs <= now && (demo.config.activities || demo.config.recovery)) actions.unshift('refresh');

  return actions;
}

@Component({
  selector: 'app-admin-demo-accounts',
  standalone: true,
  imports: [DatePipe, TitleCasePipe, MatButtonModule, MatCardModule, MatDialogModule, MatFormFieldModule,
    MatIconModule, MatInputModule, MatMenuModule, MatProgressBarModule, MatTooltipModule],
  templateUrl: './admin-demo-accounts.component.html',
  styleUrl: './admin-demo-accounts.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminDemoAccountsComponent {
  private readonly admin = inject(AdminService);
  private readonly dialog = inject(MatDialog);
  private sequence = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly now = signal(Date.now());
  readonly haptics = inject(AppHapticsService);
  readonly active = input(true);
  readonly focusUid = input('');
  readonly findUser = output<void>();
  readonly changed = output<void>();
  readonly loading = signal(true);
  readonly failed = signal(false);
  readonly search = signal('');
  readonly rows = signal<DemoRow[]>([]);
  readonly labels = demoActions;
  readonly icons: Record<DemoAction, string> = {
    populate: 'science', refresh: 'update', verify: 'fact_check', extend: 'more_time', expire: 'timer_off',
    reset: 'restart_alt', remove: 'delete_outline', retry: 'replay',
  };
  readonly accounts = computed(() => this.rows().map(row => {
    const { demo } = row;
    const state = demo.expires <= this.now() && demo.action !== 'remove' ? 'expired' : demo.state;

    return { ...row, state, profile: demoProfiles[demo.config.profile], files: demo.counts.events + demo.counts.routes,
      pending: state === 'queued' || state === 'writing', actions: demoOptions(demo, this.now()) };
  }));
  readonly filtered = computed(() => {
    const filter = this.search().trim().toLowerCase();

    return this.accounts().filter(row => [row.email, row.uid, row.profile, row.state].some(text => text.toLowerCase().includes(filter)));
  });
  readonly totals = computed(() => {
    const rows = this.accounts();

    return [
      { label: 'Ready', icon: 'check_circle', count: rows.filter(row => row.state === 'ready').length },
      { label: 'In progress', icon: 'sync', count: rows.filter(row => row.pending).length },
      { label: 'Needs attention', icon: 'error_outline', count: rows.filter(row => row.state === 'failed').length },
      { label: 'Expired', icon: 'timer_off', count: rows.filter(row => row.state === 'expired').length },
    ];
  });

  constructor() {
    effect(onCleanup => {
      if (!this.active()) return;
      this.search.set(this.focusUid());
      untracked(() => void this.load());
      onCleanup(() => {
        ++this.sequence;
        clearTimeout(this.timer);
      });
    });
  }

  async load(manual = false): Promise<void> {
    if (!this.active()) return;
    const request = ++this.sequence;
    clearTimeout(this.timer);
    this.loading.set(true);

    try {
      const rows = new Map<string, DemoRow>();
      let after: string | null = null;

      do {
        const response = await this.admin.demoAccounts(after ? { mode: 'list', after } : { mode: 'list' });

        if (request !== this.sequence) return;

        if (!('rows' in response) || response.next && rows.has(response.next)) throw new Error('Invalid page.');
        response.rows.forEach(row => rows.set(row.uid, row));
        after = response.next;
      } while (after);

      this.now.set(Date.now());
      this.rows.set([...rows.values()].sort((a, b) => b.demo.updated - a.demo.updated));
      this.failed.set(false);

      if (manual) this.haptics.success();
      const pending = this.accounts().some(row => row.pending);
      this.timer = setTimeout(() => void this.load(), pending ? 4000 : 60000);
    } catch {
      if (request !== this.sequence) return;
      this.failed.set(true);

      if (manual) this.haptics.error();
    } finally {
      if (request === this.sequence) this.loading.set(false);
    }
  }

  open(row: DemoRow, action: DemoAction): void {
    if (!demoOptions(row.demo, Date.now()).includes(action)) return;
    this.haptics.selection();
    openDemoDialog(this.dialog, { ...row, action }).subscribe(done => {
      if (!done) return;

      if (action === 'remove') this.search.set('');
      this.changed.emit();
      void this.load();
    });
  }
}
