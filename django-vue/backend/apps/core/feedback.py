"""Private feedback for members and the application's superuser inbox."""
from uuid import uuid4

from django.db import transaction
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.exceptions import APIException, NotFound, PermissionDenied
from rest_framework.permissions import BasePermission, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .maintenance import ApplicationAvailable
from .models import Feedback, FeedbackReply

PRIVATE = {'Cache-Control': 'private, no-store'}
PAGE_SIZE = 20


class FeedbackMember(BasePermission):
    def has_permission(self, request, view):
        user = request.user
        return user.is_active and not user.is_staff and not user.is_superuser


class FeedbackManager(BasePermission):
    def has_permission(self, request, view):
        user = request.user
        return user.is_active and user.is_superuser


class FeedbackConflict(APIException):
    status_code = 409
    default_detail = 'Geri bildirim değişti. Listeyi yeniden yükleyin.'


class FeedbackInput(serializers.Serializer):
    """Reject extra fields and implicit numeric-to-string coercion."""

    def to_internal_value(self, data):
        if (not isinstance(data, dict) or set(data) - set(self.fields)
                or any(not isinstance(value, str) for value in data.values())):
            raise serializers.ValidationError({'detail': 'Geri bildirim alanlarını kontrol edin.'})
        return super().to_internal_value(data)


class SubmissionInput(FeedbackInput):
    kind = serializers.ChoiceField(choices=Feedback.Kind.choices)
    message = serializers.CharField(max_length=2000)


class RevisionInput(FeedbackInput):
    revision = serializers.UUIDField()


class ReplyInput(RevisionInput):
    code = serializers.ChoiceField(choices=FeedbackReply.Code.choices)


class AcknowledgeReplyInput(FeedbackInput):
    feedback_id = serializers.UUIDField()
    id = serializers.UUIDField()


class FeedbackReplySerializer(serializers.ModelSerializer):
    class Meta:
        model = FeedbackReply
        fields = ['id', 'code', 'created_at']


class PendingReplySerializer(FeedbackReplySerializer):
    feedback_id = serializers.UUIDField()

    class Meta(FeedbackReplySerializer.Meta):
        fields = [*FeedbackReplySerializer.Meta.fields, 'feedback_id']


class FeedbackItem(serializers.ModelSerializer):
    username = serializers.CharField(source='sender.username')
    replies = FeedbackReplySerializer(many=True)

    class Meta:
        model = Feedback
        fields = ['id', 'revision', 'kind', 'message', 'created_at', 'username', 'read', 'replies']


class FeedbackQuery(serializers.Serializer):
    page = serializers.IntegerField(min_value=1, max_value=2**31 - 1, default=1)


class FeedbackCount(serializers.Serializer):
    count = serializers.IntegerField()


class FeedbackPage(FeedbackCount):
    results = FeedbackItem(many=True)


class FeedbackList(APIView):
    permission_classes = [IsAuthenticated, ApplicationAvailable, FeedbackMember | FeedbackManager]

    @extend_schema(parameters=[FeedbackQuery], responses=FeedbackPage)
    def get(self, request):
        """Return the sender's own submissions or the superuser inbox, 20 newest first."""
        query = FeedbackQuery(data=request.query_params)
        query.is_valid(raise_exception=True)
        start = (query.validated_data['page'] - 1) * PAGE_SIZE
        rows = Feedback.objects.all()
        if not request.user.is_superuser:
            rows = rows.filter(sender=request.user)
        page = rows.select_related('sender').prefetch_related('replies')[start:start + PAGE_SIZE]
        return Response({'count': rows.count(), 'results': FeedbackItem(page, many=True).data}, headers=PRIVATE)

    @extend_schema(request=SubmissionInput, responses={204: None})
    def post(self, request):
        if request.user.is_superuser:
            raise PermissionDenied()
        serializer = SubmissionInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        Feedback.objects.create(sender=request.user, **serializer.validated_data)
        return Response(status=204)


class UnreadFeedbackCount(APIView):
    permission_classes = [IsAuthenticated, ApplicationAvailable, FeedbackManager]

    @extend_schema(responses=FeedbackCount)
    def get(self, request):
        return Response({'count': Feedback.objects.filter(read=False).count()}, headers=PRIVATE)


def mark_read(pk, revision):
    """Claim the revision before writing any replies or deleting related rows."""
    changed = Feedback.objects.filter(pk=pk, revision=revision).update(
        read=True, revision=uuid4(), updated_at=timezone.now(),
    )
    if not changed:
        if not Feedback.objects.filter(pk=pk).exists():
            raise NotFound('Geri bildirim bulunamadı.')
        raise FeedbackConflict()


class ReadFeedback(APIView):
    permission_classes = [IsAuthenticated, ApplicationAvailable, FeedbackManager]

    @extend_schema(request=RevisionInput, responses={204: None})
    def post(self, request, pk):
        serializer = RevisionInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        mark_read(pk, serializer.validated_data['revision'])
        return Response(status=204)


class ReplyToFeedback(APIView):
    permission_classes = [IsAuthenticated, ApplicationAvailable, FeedbackManager]

    @extend_schema(request=ReplyInput, responses={204: None})
    @transaction.atomic
    def post(self, request, pk):
        serializer = ReplyInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        mark_read(pk, serializer.validated_data['revision'])
        FeedbackReply.objects.create(feedback_id=pk, code=serializer.validated_data['code'])
        return Response(status=204)


class RemoveFeedback(APIView):
    permission_classes = [IsAuthenticated, ApplicationAvailable, FeedbackManager]

    @extend_schema(request=RevisionInput, responses={204: None})
    @transaction.atomic
    def post(self, request, pk):
        """Delete the submission, its replies and all pending notifications atomically."""
        serializer = RevisionInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        mark_read(pk, serializer.validated_data['revision'])
        Feedback.objects.filter(pk=pk).delete()
        return Response(status=204)


class PendingReplies(APIView):
    permission_classes = [IsAuthenticated, ApplicationAvailable, FeedbackMember]

    @extend_schema(responses=PendingReplySerializer(many=True))
    def get(self, request):
        replies = FeedbackReply.objects.filter(feedback__sender=request.user, acknowledged=False)
        return Response(PendingReplySerializer(replies, many=True).data, headers=PRIVATE)


class AcknowledgeReply(APIView):
    permission_classes = [IsAuthenticated, ApplicationAvailable, FeedbackMember]

    @extend_schema(request=AcknowledgeReplyInput, responses={204: None})
    def post(self, request):
        serializer = AcknowledgeReplyInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        owned = FeedbackReply.objects.filter(feedback__sender=request.user, **serializer.validated_data)
        if not owned.update(acknowledged=True, updated_at=timezone.now()):
            raise NotFound('Yanıt bulunamadı.')
        return Response(status=204)
