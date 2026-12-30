CREATE TABLE exchange_support_tickets (
 id uuid PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES walwel_users(id),
 request_key uuid NOT NULL,
 subject text NOT NULL CHECK(char_length(subject) BETWEEN 3 AND 120),
 department text NOT NULL CHECK(department IN('account','deposit','withdrawal','trading','banking','other')),
 priority text NOT NULL CHECK(priority IN('normal','high','low')),
 status text NOT NULL DEFAULT 'open' CHECK(status IN('open','answered','closed')),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,request_key)
);
CREATE INDEX exchange_support_user_updated ON exchange_support_tickets(user_id,updated_at DESC,id);
CREATE TABLE exchange_support_messages (
 id bigserial PRIMARY KEY,
 ticket_id uuid NOT NULL REFERENCES exchange_support_tickets(id),
 request_key uuid NOT NULL,
 author text NOT NULL DEFAULT 'customer' CHECK(author IN('customer','support')),
 body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 2000),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(ticket_id,request_key)
);
CREATE INDEX exchange_support_thread ON exchange_support_messages(ticket_id,id DESC);
REVOKE ALL ON exchange_support_tickets,exchange_support_messages FROM PUBLIC;
REVOKE ALL ON SEQUENCE exchange_support_messages_id_seq FROM PUBLIC;
