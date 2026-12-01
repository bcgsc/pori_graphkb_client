import {
  List,
  ListItem,
  ListItemText,
} from '@mui/material';
import React, { useEffect } from 'react';
import { Link, useLocation } from 'react-router';

import LetterIcon from '@/components/LetterIcon';

function useScrollToHash() {
  const { pathname, hash, key } = useLocation();

  useEffect(() => {
    if (!hash) {
      window.scrollTo(0, 0);
      return;
    }

    const targetId = hash.slice(1);
    const element = document.getElementById(targetId);

    if (element) {
      element.scrollIntoView({ behavior: 'smooth' });
    }
  }, [pathname, hash, key]);

  return null;
}

interface TableOfContentsProps {
  sections: {
    id: string;
    label: string;
  }[];
}

const TableOfContents = ({ sections }: TableOfContentsProps) => {
  useScrollToHash();
  return (
    <List>
      {sections.map(({ id, label }) => (
        <ListItem key={id}>
          <LetterIcon value={label.slice(0, 1)} />
          <ListItemText>
            <Link to={`.#${id}`}> {label}</Link>
          </ListItemText>
        </ListItem>
      ))}
    </List>
  );
};

export default TableOfContents;
