import { SectionComponent } from '../../shared/section/section.component';
import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { FinancialStats } from '../../../services/admin.service';
import { getNumberFormatter } from '../../../helpers/number-format.helper';

@Component({
    selector: 'app-admin-financials',
    templateUrl: './admin-financials.component.html',
    styleUrls: ['./admin-financials.component.scss'],
    standalone: true,
    imports: [
        SectionComponent,
        CommonModule,
        MatIconModule,
        MatProgressSpinnerModule,
        MatButtonModule,
        MatCardModule
    ]
})
export class AdminFinancialsComponent {
    @Input() stats: FinancialStats | null = null;
    @Input() loading = false;

    formatCurrency(amountCents: number, currency: string): string {
        return getNumberFormatter(undefined, {
            style: 'currency',
            currency: currency.toUpperCase()
        }).format(amountCents / 100);
    }

    openExternalLink(url: string | null | undefined): void {
        if (url) {
            window.open(url, '_blank');
        }
    }
}
