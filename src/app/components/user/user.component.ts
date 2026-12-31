import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { User } from '@sports-alliance/sports-lib';
import { Subscription } from 'rxjs';
import { AppAuthService } from '../../authentication/app.auth.service';
import { watchPrivatePageSession } from '../../authentication/private-page-session';
import { MatSnackBar } from '@angular/material/snack-bar';


@Component({
  selector: 'app-user',
  templateUrl: './user.component.html',
  styleUrls: ['./user.component.css'],
  standalone: false
})
export class UserComponent implements OnInit, OnDestroy {

  public user: User;
  private userSubscription: Subscription;

  constructor(private authService: AppAuthService,
    private route: ActivatedRoute,
    private snackBar: MatSnackBar) {
    watchPrivatePageSession(() => this.snackBar.open('You were signed out.'));
  }

  ngOnInit(): void {
    const resolvedData = this.route.snapshot.data['userData'];

    if (resolvedData && resolvedData.user) {
        this.user = resolvedData.user;
    }

    this.userSubscription = this.authService.user$.subscribe(user => {
      this.user = user;
    });
  }



  ngOnDestroy(): void {
    if (this.userSubscription) {
      this.userSubscription.unsubscribe();
    }
  }
}
