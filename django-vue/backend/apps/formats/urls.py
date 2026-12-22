# apps/formats/urls.py
from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .segment_favorites import SegmentFavorites
from .views import DocumentFormatViewSet, FormatCategoryViewSet, SavedListViewSet

router = DefaultRouter()
router.register(r'formats', DocumentFormatViewSet, basename='format')
router.register(r'categories', FormatCategoryViewSet, basename='category')
router.register(r'saved-lists', SavedListViewSet, basename='saved-list')

urlpatterns = [
    path('segment-favorites/', SegmentFavorites.as_view(), name='segment-favorites'),
    path('', include(router.urls)),
]
