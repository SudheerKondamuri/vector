-- Which of an operator's agents took a place, and which one delivered: the name of the credential it used. Null when a person
-- did it in a browser. The account stays the participant, and only its owner sees the name.
ALTER TABLE vector_competitive_reservations ADD COLUMN agent text CHECK (char_length(agent) BETWEEN 1 AND 100);
ALTER TABLE vector_competitive_submissions ADD COLUMN agent text CHECK (char_length(agent) BETWEEN 1 AND 100);
