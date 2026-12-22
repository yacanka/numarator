# apps/documents/urls.py
from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .historical import HistoricalCreate, HistoricalPreview
from .views import DocumentStatusViewSet, GeneratedDocumentViewSet

router = DefaultRouter()
router.register(r'documents', GeneratedDocumentViewSet, basename='document')
router.register(r'document-statuses', DocumentStatusViewSet, basename='document-status')

urlpatterns = [
    path('documents/historical/preview/', HistoricalPreview.as_view(), name='historical_preview'),
    path('documents/historical/', HistoricalCreate.as_view(), name='historical_import'),
    path('', include(router.urls)),
]
