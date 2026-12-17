# apps/documents/urls.py
from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import DocumentStatusViewSet, GeneratedDocumentViewSet

router = DefaultRouter()
router.register(r'documents', GeneratedDocumentViewSet, basename='document')
router.register(r'document-statuses', DocumentStatusViewSet, basename='document-status')

urlpatterns = [path('', include(router.urls))]