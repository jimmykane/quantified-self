import { AnalyzeSetupService } from '../../services/analyze-setup.service';
import { Auth } from 'app/firebase/auth';
import { Component, inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

@Component({
    selector: 'app-payment-cancel',
    standalone: true,
    imports: [CommonModule, MatCardModule, MatButtonModule, RouterModule],
    templateUrl: './payment-cancel.component.html',
    styleUrls: ['./payment-cancel.component.scss']
})
export class PaymentCancelComponent implements OnInit {
    private readonly setup = inject(AnalyzeSetupService);
    private readonly auth = inject(Auth, { optional: true });
    private readonly router = inject(Router);
    private readonly route = inject(ActivatedRoute);

    ngOnInit(): void {
        const uid = this.auth?.currentUser?.uid;

        if (uid && this.setup.checkoutReturn(uid, this.route.snapshot.queryParamMap)) {
            void this.router.navigate(['/subscriptions'], { queryParams: { setup: 'analyze' }, replaceUrl: true });
        }
    }
}
