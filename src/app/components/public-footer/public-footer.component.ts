import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { environment } from '../../../environments/environment';
import { AppHapticsService } from '../../services/app.haptics.service';
import { QUANTIFIED_SELF_OPERATOR } from '../../shared/company-contact';
import {
  QUANTIFIED_SELF_LICENSE_ID,
  QUANTIFIED_SELF_LICENSE_URL,
  QUANTIFIED_SELF_SOURCE_URL,
} from '../../shared/open-source-license';
import { QUANTIFIED_SELF_STATUS_PAGE_URL } from '../../shared/status-page-url';

@Component({
  selector: 'app-public-footer',
  templateUrl: './public-footer.component.html',
  styleUrls: ['./public-footer.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class PublicFooterComponent {
  readonly compact = input(false);
  private readonly haptics = inject(AppHapticsService);
  public readonly currentYear = new Date().getFullYear();
  public readonly operator = QUANTIFIED_SELF_OPERATOR;
  public readonly supportEmail = environment.supportEmail;
  public readonly supportMailtoHref = `mailto:${this.supportEmail}`;
  public readonly contactEmail = 'contact@quantified-self.io';
  public readonly contactMailtoHref = `mailto:${this.contactEmail}`;
  public readonly openSourceLicense = QUANTIFIED_SELF_LICENSE_ID;
  public readonly sourceCodeUrl = QUANTIFIED_SELF_SOURCE_URL;
  public readonly licenseUrl = QUANTIFIED_SELF_LICENSE_URL;
  public readonly statusPageUrl = QUANTIFIED_SELF_STATUS_PAGE_URL;

  protected onLinkClick(): void {
    this.haptics.selection();
  }
}
