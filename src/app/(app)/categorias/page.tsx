import { Tag } from 'lucide-react';

import { ArchiveButton } from '@/components/forms/archive-button';
import { EditCategoryDialog } from '@/components/forms/edit-category-dialog';
import { NewCategoryDialog } from '@/components/forms/new-category-dialog';
import { PagePlaceholder } from '@/components/page-placeholder';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { archiveCategoryAction } from '@/server/actions/categories';
import { listCategories, type Category, type CategoryWithChildren } from '@/server/dal/categories';
import { requireWalletContext } from '@/server/dal/context';

export const instant = false;

export default async function CategoriasPage() {
  const ctx = await requireWalletContext();
  const [expenseCategories, incomeCategories] = await Promise.all([
    listCategories(ctx, { kind: 'expense' }),
    listCategories(ctx, { kind: 'income' }),
  ]);

  if (expenseCategories.length === 0 && incomeCategories.length === 0) {
    return (
      <PagePlaceholder
        icon={Tag}
        title="Categorias"
        description="Nenhuma categoria cadastrada ainda."
      >
        <NewCategoryDialog parentOptions={[]} />
      </PagePlaceholder>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Categorias</h1>
      </div>

      <Tabs defaultValue="expense">
        <TabsList>
          <TabsTrigger value="expense">Despesas</TabsTrigger>
          <TabsTrigger value="income">Receitas</TabsTrigger>
        </TabsList>
        <TabsContent value="expense" className="pt-3">
          <CategoryKindSection kind="expense" categories={expenseCategories} />
        </TabsContent>
        <TabsContent value="income" className="pt-3">
          <CategoryKindSection kind="income" categories={incomeCategories} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function CategoryKindSection({
  kind,
  categories,
}: {
  kind: 'expense' | 'income';
  categories: CategoryWithChildren[];
}) {
  const parentOptions = categories.map((c) => ({ id: c.id, name: c.name }));

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <NewCategoryDialog parentOptions={parentOptions} />
      </div>
      <ul className="space-y-2">
        {categories.map((category) => (
          <li key={category.id} className="space-y-1">
            <CategoryRow category={category} kind={kind} parentOptions={parentOptions} />
            {category.children.length > 0 ? (
              <ul className="ml-5 space-y-1 border-l border-dashed border-border pl-3">
                {category.children.map((child) => (
                  <CategoryRow
                    key={child.id}
                    category={child}
                    kind={kind}
                    parentOptions={parentOptions}
                  />
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CategoryRow({
  category,
  kind,
  parentOptions,
}: {
  category: Category;
  kind: 'expense' | 'income';
  parentOptions: { id: string; name: string }[];
}) {
  return (
    <Card size="sm">
      <CardContent className="flex items-center justify-between gap-2 text-sm">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="size-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: category.color ?? 'var(--muted-foreground)' }}
            aria-hidden="true"
          />
          <span className="truncate font-medium">{category.name}</span>
          {category.isSystem ? <Badge variant="outline">Sistema</Badge> : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <EditCategoryDialog
            category={{ ...category, kind }}
            parentOptions={parentOptions}
            locked={category.isSystem}
          />
          {category.isSystem ? null : (
            <ArchiveButton
              id={category.id}
              label={`a categoria “${category.name}”`}
              action={archiveCategoryAction}
            />
          )}
        </div>
      </CardContent>
    </Card>
  );
}
