# config/urls.py
from django.contrib import admin
from django.urls import path, include
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView
from apps.core import accounts, announcements, feedback, roles
from apps.core.maintenance import MaintenanceAdmin, MaintenanceStatus
from apps.documents.analytics import Analytics

urlpatterns = [
    path('admin/', admin.site.urls),
    path('api/schema/', SpectacularAPIView.as_view(), name='schema'),
    path('api/docs/', SpectacularSwaggerView.as_view(url_name='schema'), name='swagger-ui'),
    path('api/v1/', include('apps.formats.urls')),
    path('api/v1/', include('apps.documents.urls')),
    path('api/v1/auth/', include('apps.core.auth_urls')),
    path('api/v1/analytics/', Analytics.as_view(), name='analytics'),
    path('api/v1/announcements/', announcements.AnnouncementList.as_view(), name='announcements'),
    path('api/v1/announcements/<uuid:pk>/', announcements.AnnouncementDetail.as_view(), name='announcement_detail'),
    path('api/v1/announcements/pending/', announcements.PendingAnnouncements.as_view(), name='pending_announcements'),
    path('api/v1/announcements/acknowledge/', announcements.AcknowledgeAnnouncements.as_view(),
         name='acknowledge_announcements'),
    path('api/v1/feedback/', feedback.FeedbackList.as_view(), name='feedback'),
    path('api/v1/feedback/unread-count/', feedback.UnreadFeedbackCount.as_view(), name='feedback_unread_count'),
    path('api/v1/feedback/<uuid:pk>/read/', feedback.ReadFeedback.as_view(), name='feedback_read'),
    path('api/v1/feedback/<uuid:pk>/reply/', feedback.ReplyToFeedback.as_view(), name='feedback_reply'),
    path('api/v1/feedback/<uuid:pk>/remove/', feedback.RemoveFeedback.as_view(), name='feedback_remove'),
    path('api/v1/feedback/pending/', feedback.PendingReplies.as_view(), name='feedback_pending'),
    path('api/v1/feedback/acknowledge/', feedback.AcknowledgeReply.as_view(), name='feedback_acknowledge'),
    path('api/v1/maintenance/', MaintenanceStatus.as_view(), name='maintenance_status'),
    path('api/v1/settings/maintenance/', MaintenanceAdmin.as_view(), name='maintenance_settings'),
    path('api/v1/auth/register/', accounts.Register.as_view(), name='register'),
    path('api/v1/users/', accounts.AccountList.as_view(), name='users'),
    path('api/v1/users/<int:pk>/', accounts.AccountDetail.as_view(), name='user_detail'),
    path('api/v1/roles/', roles.RoleList.as_view(), name='roles'),
    path('api/v1/roles/<slug:code>/', roles.RoleDetail.as_view(), name='role_detail'),
    path('api/v1/invitations/', accounts.InvitationList.as_view(), name='invitations'),
    path('api/v1/invitations/<uuid:pk>/revoke/', accounts.RevokeInvitation.as_view(), name='revoke_invitation'),
    path('api/v1/invitations/<uuid:pk>/reveal/', accounts.RevealInvitation.as_view(), name='reveal_invitation'),
    path('api/v1/integrations/', include('apps.integrations.urls')),
    path('api/private/v1/', include('apps.integrations.private_urls')),
]
