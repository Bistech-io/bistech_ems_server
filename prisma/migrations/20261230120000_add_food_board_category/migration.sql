-- Food announcements are pinned board notices in their own category
ALTER TYPE "FeedbackCategory" ADD VALUE IF NOT EXISTS 'food';
