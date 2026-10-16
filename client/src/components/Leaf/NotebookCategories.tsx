import { useId, useState } from 'react';
import { Button } from '@librechat/client';
import { ChevronDown, ChevronRight, Folder } from 'lucide-react';
import useLocalize from '~/hooks/useLocalize';

interface CategoryNode {
  name: string;
  path: string[];
  children: Map<string, CategoryNode>;
}

export function categoryTree(paths: string[][]): CategoryNode[] {
  const roots = new Map<string, CategoryNode>();
  for (const path of paths) {
    let level = roots;
    for (let index = 0; index < path.length; index++) {
      const name = path[index];
      let node = level.get(name);
      if (!node) {
        node = { name, path: path.slice(0, index + 1), children: new Map() };
        level.set(name, node);
      }
      level = node.children;
    }
  }
  return [...roots.values()];
}

function CategoryBranch({
  node,
  selectedKey,
  disabled,
  onSelect,
}: {
  node: CategoryNode;
  selectedKey: string;
  disabled: boolean;
  onSelect: (path: string[]) => void;
}) {
  const localize = useLocalize();
  const [expanded, setExpanded] = useState(true);
  const childrenId = useId();
  const hasChildren = node.children.size > 0;
  return (
    <li>
      <div className="flex min-w-0 items-center gap-1">
        {hasChildren ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`${localize(expanded ? 'com_ui_collapse' : 'com_ui_expand')} ${node.path.join(' / ')}`}
            aria-expanded={expanded}
            aria-controls={childrenId}
            disabled={disabled}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? (
              <ChevronDown className="size-4" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-4" aria-hidden="true" />
            )}
          </Button>
        ) : (
          <span className="size-8 shrink-0" aria-hidden="true" />
        )}
        <Button
          type="button"
          variant={selectedKey === JSON.stringify(node.path) ? 'secondary' : 'ghost'}
          size="sm"
          className="max-w-full justify-start"
          aria-label={node.path.join(' / ')}
          aria-pressed={selectedKey === JSON.stringify(node.path)}
          disabled={disabled}
          onClick={() => onSelect(node.path)}
        >
          <Folder className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{node.name}</span>
        </Button>
      </div>
      {hasChildren && (
        <ul
          id={childrenId}
          hidden={!expanded}
          className="ml-3 space-y-1 border-l border-border-light pl-2"
        >
          {[...node.children.values()].map((child) => (
            <CategoryBranch
              key={JSON.stringify(child.path)}
              node={child}
              selectedKey={selectedKey}
              disabled={disabled}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export default function NotebookCategories({
  paths,
  selected,
  disabled,
  onSelect,
}: {
  paths: string[][];
  selected: string[] | undefined;
  disabled: boolean;
  onSelect: (path: string[] | undefined) => void;
}) {
  const localize = useLocalize();
  const key = JSON.stringify(selected);
  return (
    <nav aria-label={localize('com_ui_notebook_categories')} className="space-y-2">
      <Button
        variant={selected === undefined ? 'secondary' : 'ghost'}
        size="sm"
        className="w-full justify-start"
        aria-pressed={selected === undefined}
        disabled={disabled}
        onClick={() => onSelect(undefined)}
      >
        {localize('com_ui_notebook_all')}
      </Button>
      <Button
        variant={selected?.length === 0 ? 'secondary' : 'ghost'}
        size="sm"
        className="w-full justify-start"
        aria-pressed={selected?.length === 0}
        disabled={disabled}
        onClick={() => onSelect([])}
      >
        {localize('com_ui_notebook_unfiled')}
      </Button>
      <ul className="space-y-1">
        {categoryTree(paths).map((node) => (
          <CategoryBranch
            key={JSON.stringify(node.path)}
            node={node}
            selectedKey={key}
            disabled={disabled}
            onSelect={onSelect}
          />
        ))}
      </ul>
    </nav>
  );
}
