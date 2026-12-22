from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.maintenance import ApplicationAvailable
from apps.core.permissions import SavedListAccess
from .engine.segments import SEGMENT_REGISTRY
from .models import SegmentFavorite
from .serializers import FormatFavoriteSerializer


class SegmentFavoriteInput(FormatFavoriteSerializer):
    type = serializers.ChoiceField(choices=list(SEGMENT_REGISTRY))


class SegmentFavoriteResponse(serializers.Serializer):
    success = serializers.BooleanField()
    data = serializers.ListField(child=serializers.CharField())


class SegmentFavorites(APIView):
    """Personal segment palette for format editors."""

    permission_classes = [ApplicationAvailable, SavedListAccess]

    @extend_schema(responses=SegmentFavoriteResponse)
    def get(self, request):
        kinds = request.user.segment_favorites.order_by('pk').values_list('segment_type', flat=True)
        return Response({'success': True, 'data': list(kinds)}, headers={'Cache-Control': 'private, no-store'})

    @extend_schema(request=SegmentFavoriteInput, responses=SegmentFavoriteResponse)
    def post(self, request):
        serializer = SegmentFavoriteInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        kind = serializer.validated_data['type']
        if serializer.validated_data['favorite']:
            SegmentFavorite.objects.get_or_create(owner=request.user, segment_type=kind)
        else:
            request.user.segment_favorites.filter(segment_type=kind).delete()
        return self.get(request)
