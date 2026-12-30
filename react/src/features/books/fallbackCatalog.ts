import { buildReadCandidates, type BookSearchResult } from './bookTypes';

type FallbackSpec = { id: number; title: string; author: string; subjects: string[]; downloads: number };

// A small, verified slice of Project Gutenberg used only when Gutendex is
// unreachable, so Books never goes empty and every fallback title still reads.
const SPECS: FallbackSpec[] = [
  { id: 1342, title: 'Pride and Prejudice', author: 'Jane Austen', subjects: ['Romance', 'Classics'], downloads: 65000 },
  { id: 84, title: 'Frankenstein; or, The Modern Prometheus', author: 'Mary Wollstonecraft Shelley', subjects: ['Horror', 'Science fiction', 'Classics'], downloads: 60000 },
  { id: 1661, title: 'The Adventures of Sherlock Holmes', author: 'Arthur Conan Doyle', subjects: ['Mystery', 'Adventure', 'Classics'], downloads: 50000 },
  { id: 2701, title: 'Moby Dick; Or, The Whale', author: 'Herman Melville', subjects: ['Adventure', 'Classics'], downloads: 45000 },
  { id: 11, title: "Alice's Adventures in Wonderland", author: 'Lewis Carroll', subjects: ['Fantasy', 'Children', 'Classics'], downloads: 42000 },
  { id: 98, title: 'A Tale of Two Cities', author: 'Charles Dickens', subjects: ['History', 'Classics'], downloads: 38000 },
  { id: 1400, title: 'Great Expectations', author: 'Charles Dickens', subjects: ['Classics', 'Romance'], downloads: 35000 },
  { id: 1260, title: 'Jane Eyre: An Autobiography', author: 'Charlotte Brontë', subjects: ['Romance', 'Classics'], downloads: 34000 },
  { id: 768, title: 'Wuthering Heights', author: 'Emily Brontë', subjects: ['Romance', 'Classics'], downloads: 33000 },
  { id: 174, title: 'The Picture of Dorian Gray', author: 'Oscar Wilde', subjects: ['Classics', 'Horror'], downloads: 32000 },
  { id: 345, title: 'Dracula', author: 'Bram Stoker', subjects: ['Horror', 'Classics'], downloads: 31000 },
  { id: 64317, title: 'The Great Gatsby', author: 'F. Scott Fitzgerald', subjects: ['Classics', 'Romance'], downloads: 30000 },
  { id: 103, title: 'Around the World in Eighty Days', author: 'Jules Verne', subjects: ['Adventure', 'Classics'], downloads: 29000 },
  { id: 1184, title: 'The Count of Monte Cristo', author: 'Alexandre Dumas', subjects: ['Adventure', 'Classics'], downloads: 28000 },
  { id: 135, title: 'Les Misérables', author: 'Victor Hugo', subjects: ['History', 'Classics'], downloads: 26000 },
  { id: 2554, title: 'Crime and Punishment', author: 'Fyodor Dostoyevsky', subjects: ['Mystery', 'Classics'], downloads: 25000 },
  { id: 1727, title: 'The Odyssey', author: 'Homer', subjects: ['Poetry', 'Classics', 'Adventure'], downloads: 24000 },
  { id: 6130, title: 'The Iliad', author: 'Homer', subjects: ['Poetry', 'Classics', 'History'], downloads: 22000 },
  { id: 55, title: 'The Wonderful Wizard of Oz', author: 'L. Frank Baum', subjects: ['Fantasy', 'Children'], downloads: 21000 },
  { id: 16, title: 'Peter Pan', author: 'J. M. Barrie', subjects: ['Fantasy', 'Children', 'Adventure'], downloads: 20000 },
  { id: 113, title: 'The Secret Garden', author: 'Frances Hodgson Burnett', subjects: ['Children', 'Classics'], downloads: 19000 },
  { id: 45, title: 'Anne of Green Gables', author: 'L. M. Montgomery', subjects: ['Children', 'Romance', 'Classics'], downloads: 18000 },
  { id: 120, title: 'Treasure Island', author: 'Robert Louis Stevenson', subjects: ['Adventure', 'Children', 'Classics'], downloads: 17000 },
  { id: 236, title: 'The Jungle Book', author: 'Rudyard Kipling', subjects: ['Adventure', 'Children', 'Classics'], downloads: 16000 },
  { id: 35, title: 'The Time Machine', author: 'H. G. Wells', subjects: ['Science fiction', 'Classics'], downloads: 15000 },
  { id: 36, title: 'The War of the Worlds', author: 'H. G. Wells', subjects: ['Science fiction', 'Classics'], downloads: 14500 },
  { id: 215, title: 'The Call of the Wild', author: 'Jack London', subjects: ['Adventure', 'Classics'], downloads: 14000 },
  { id: 2852, title: 'The Hound of the Baskervilles', author: 'Arthur Conan Doyle', subjects: ['Mystery', 'Adventure', 'Classics'], downloads: 13500 },
  { id: 33, title: 'The Scarlet Letter', author: 'Nathaniel Hawthorne', subjects: ['Romance', 'History', 'Classics'], downloads: 13000 },
  { id: 219, title: 'Heart of Darkness', author: 'Joseph Conrad', subjects: ['Adventure', 'Classics'], downloads: 12500 },
  { id: 5200, title: 'Metamorphosis', author: 'Franz Kafka', subjects: ['Classics', 'Science fiction'], downloads: 12000 },
  { id: 2680, title: 'Meditations', author: 'Marcus Aurelius', subjects: ['History', 'Classics'], downloads: 11500 },
  { id: 1497, title: 'The Republic', author: 'Plato', subjects: ['History', 'Classics'], downloads: 11000 },
  { id: 132, title: 'The Art of War', author: 'Sunzi', subjects: ['History', 'Classics'], downloads: 10500 },
  { id: 1232, title: 'The Prince', author: 'Niccolò Machiavelli', subjects: ['History', 'Classics'], downloads: 10000 },
  { id: 2130, title: 'Utopia', author: 'Thomas More', subjects: ['History', 'Classics'], downloads: 9500 },
  { id: 158, title: 'Emma', author: 'Jane Austen', subjects: ['Romance', 'Classics'], downloads: 9000 },
  { id: 161, title: 'Sense and Sensibility', author: 'Jane Austen', subjects: ['Romance', 'Classics'], downloads: 8500 },
  { id: 105, title: 'Persuasion', author: 'Jane Austen', subjects: ['Romance', 'Classics'], downloads: 8000 },
  { id: 155, title: 'The Moonstone', author: 'Wilkie Collins', subjects: ['Mystery', 'Classics'], downloads: 7500 },
  { id: 583, title: 'The Woman in White', author: 'Wilkie Collins', subjects: ['Mystery', 'Classics'], downloads: 7000 },
  { id: 289, title: 'The Wind in the Willows', author: 'Kenneth Grahame', subjects: ['Children', 'Fantasy', 'Classics'], downloads: 6500 },
  { id: 2591, title: "Grimms' Fairy Tales", author: 'Jacob Grimm and Wilhelm Grimm', subjects: ['Children', 'Fantasy'], downloads: 6000 },
  { id: 139, title: 'The Lost World', author: 'Arthur Conan Doyle', subjects: ['Adventure', 'Science fiction'], downloads: 5500 },
  { id: 201, title: 'Flatland: A Romance of Many Dimensions', author: 'Edwin Abbott Abbott', subjects: ['Science fiction', 'Classics'], downloads: 5000 },
  { id: 20203, title: 'Autobiography of Benjamin Franklin', author: 'Benjamin Franklin', subjects: ['Biography', 'History'], downloads: 4800 },
  { id: 23, title: 'Narrative of the Life of Frederick Douglass', author: 'Frederick Douglass', subjects: ['Biography', 'History'], downloads: 4600 },
  { id: 65061, title: 'The Boston Cooking-School Cook Book', author: 'Fannie Merritt Farmer', subjects: ['Cooking'], downloads: 4200 },
];

export const FALLBACK_BOOKS: BookSearchResult[] = SPECS.map(({ id, title, author, subjects, downloads }) => {
  const txt = `https://www.gutenberg.org/cache/epub/${id}/pg${id}.txt`;
  const workKey = `pg:${id}`;
  const iaId = `pg${id}`;
  return {
    title,
    author,
    coverUrl: `https://www.gutenberg.org/cache/epub/${id}/pg${id}.cover.medium.jpg`,
    year: '',
    language: 'en',
    publisher: 'Project Gutenberg',
    pageCount: 0,
    filetype: 'epub',
    ratingCount: downloads,
    description: '',
    subjects,
    isbn: '',
    isbn13: '',
    categories: subjects.slice(0, 3),
    sourceLabel: 'Project Gutenberg',
    workKey,
    iaId,
    gutenbergId: id,
    downloadUrls: {
      epub: `https://www.gutenberg.org/ebooks/${id}.epub.noimages`,
      txt,
    },
    readCandidates: buildReadCandidates({ readSourceUrl: txt, iaId, workKey }),
  };
});
