from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from apps.core.models import Role, UserRole
from .models import DocumentFormat, FormatCategory


class ProductionFavoriteTests(APITestCase):
    url = '/api/v1/formats/'

    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user('operator')
        cls.other = get_user_model().objects.create_user('other')
        for user in (cls.owner, cls.other):
            UserRole.objects.create(user=user, role=Role.OPERATOR)
        cls.category = FormatCategory.objects.create(name='Satış', code='SA')
        cls.first = DocumentFormat.objects.create(code='AAA', name='First', category=cls.category, status='active')
        cls.second = DocumentFormat.objects.create(code='BBB', name='Second', status='active')
        cls.third = DocumentFormat.objects.create(code='CCC', name='Third', status='active')

    def setUp(self):
        self.client.force_authenticate(self.owner)

    def favorite(self, fmt, value):
        response = self.client.post(f'{self.url}{fmt.pk}/favorite/', {'favorite': value}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, {'success': True, 'data': {'is_favorite': value}})

    def production(self, **params):
        response = self.client.get(self.url, {'production': '1', **params})
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response['Cache-Control'])
        return [(entry['code'], entry['is_favorite']) for entry in response.data['data']]

    def test_sort_before_pagination_and_preserve_normal_catalog(self):
        DocumentFormat.objects.bulk_create(
            DocumentFormat(code=f'F{i}', name=f'F{i}', status='active') for i in range(100)
        )
        original = self.client.get(self.url, {'page_size': 100}).data['data']
        self.favorite(self.first, True)
        self.favorite(self.second, True)
        self.favorite(self.first, True)
        self.assertEqual(self.production(page_size=2), [('BBB', True), ('AAA', True)])
        self.assertEqual(self.production(page_size=1, compact=1), [('BBB', True)])
        self.assertEqual(self.production(category=self.category.pk), [('AAA', True)])
        self.assertEqual(self.production(search='Third'), [('CCC', False)])
        normal = self.client.get(self.url, {'page_size': 100}).data['data']
        self.assertNotIn('is_favorite', normal[0])
        self.assertEqual([f['id'] for f in normal], [f['id'] for f in original])
        self.favorite(self.second, False)
        self.favorite(self.second, False)
        self.assertEqual(self.production(page_size=1), [('AAA', True)])
        self.assertEqual(self.production(search='Second'), [('BBB', False)])

    def test_separate_accounts_and_exclude_inactive_favorites(self):
        self.favorite(self.first, True)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.production(search='AAA'), [('AAA', False)])
        self.favorite(self.first, False)
        self.client.force_authenticate(self.owner)
        self.assertEqual(self.production(search='AAA'), [('AAA', True)])
        self.first.status = 'archived'
        self.first.save()
        self.assertEqual(self.production(search='AAA'), [])
        url = f'{self.url}{self.first.pk}/favorite/'
        self.assertEqual(self.client.post(url, {'favorite': True}, format='json').status_code, 404)
        self.favorite(self.first, False)
        self.assertFalse(self.owner.format_favorites.exists())

    def test_validate_input_and_require_production_permission(self):
        url = f'{self.url}{self.first.pk}/favorite/'
        for data in ({}, {'favorite': 'maybe'}, {'favorite': None}, {'favorite': 'false'}, {'favorite': 1}):
            self.assertEqual(self.client.post(url, data, format='json').status_code, 400)
        self.client.force_authenticate(get_user_model().objects.create_user('viewer'))
        self.assertEqual(self.client.post(url, {'favorite': True}, format='json').status_code, 403)
        self.assertEqual(self.client.get(self.url, {'production': 1}).status_code, 403)
