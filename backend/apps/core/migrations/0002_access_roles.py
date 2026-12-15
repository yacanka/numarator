from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0001_initial'),
    ]

    operations = [
        migrations.AlterField(
            model_name='invitation',
            name='role',
            field=models.SlugField(default='viewer', max_length=36),
        ),
        migrations.AlterField(
            model_name='userrole',
            name='role',
            field=models.SlugField(default='viewer', max_length=36),
        ),
        migrations.CreateModel(
            name='AccessRole',
            fields=[
                ('code', models.SlugField(max_length=36, primary_key=True, serialize=False)),
                ('name', models.CharField(max_length=80, unique=True)),
                ('permissions', models.JSONField(default=list)),
                ('is_default', models.BooleanField(default=False)),
            ],
            options={
                'ordering': ['-is_default', 'name'],
                'constraints': [models.UniqueConstraint(condition=models.Q(('is_default', True)), fields=('is_default',), name='one_default_access_role')],
            },
        ),
    ]
